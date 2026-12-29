"""Automated tests for Officer Review Workflow, persistence, pending queue & RBAC."""

from __future__ import annotations

import io
import os
import sys
import wave
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@pytest.fixture()
def client(tmp_path):
    db_file = tmp_path / "test_officer_review.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"

    from app.core.config import get_settings

    get_settings.cache_clear()

    from app.cli import create_super_admin
    from app.core.database import Base, engine
    from app.main import app

    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    assert create_super_admin("admin-rev@example.gov.in", "SuperSecret@2026!", "Chief Admin", "HQ") == 0

    with TestClient(app) as c:
        yield c


def _login(client: TestClient, email: str, password: str) -> str:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _wav_bytes() -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 8000)
    return buf.getvalue()


def test_officer_review_persistence_rbac_and_pending_queue(client: TestClient):
    admin_tok = _login(client, "admin-rev@example.gov.in", "SuperSecret@2026!")
    admin_hdr = {"Authorization": f"Bearer {admin_tok}"}

    # Create an Officer (alerts:view + alerts:manage), an Auditor (view-only), and a Constable (no alert access)
    from app.core.database import SessionLocal
    from app.core.security import hash_password
    from app.models.entities import Assignment, Notification, Role, User

    with SessionLocal() as db:
        officer_role = db.query(Role).filter(Role.code == "OFFICER").first()
        auditor_role = db.query(Role).filter(Role.code == "AUDITOR").first()
        con_role = db.query(Role).filter(Role.code == "CONSTABLE").first()

        officer = User(
            email="officer.rev@example.gov.in",
            full_name="Officer Kavya",
            badge_number="OFF-77",
            password_hash=hash_password("OfficerPass@2026!"),
            role_id=officer_role.id,
            is_active=True,
        )
        auditor = User(
            email="auditor.rev@example.gov.in",
            full_name="Auditor Kiran",
            badge_number="AUD-11",
            password_hash=hash_password("AuditorPass@2026!"),
            role_id=auditor_role.id,
            is_active=True,
        )
        constable_user = User(
            email="constable.rev@example.gov.in",
            full_name="Constable Raju",
            badge_number="CON-09",
            password_hash=hash_password("ConstablePass@2026!"),
            role_id=con_role.id,
            is_active=True,
        )
        db.add_all([officer, auditor, constable_user])
        db.commit()
        officer_id = officer.id

    officer_tok = _login(client, "officer.rev@example.gov.in", "OfficerPass@2026!")
    officer_hdr = {"Authorization": f"Bearer {officer_tok}"}
    auditor_tok = _login(client, "auditor.rev@example.gov.in", "AuditorPass@2026!")
    auditor_hdr = {"Authorization": f"Bearer {auditor_tok}"}
    con_tok = _login(client, "constable.rev@example.gov.in", "ConstablePass@2026!")
    con_hdr = {"Authorization": f"Bearer {con_tok}"}

    # Upload an audio recording with 3 threatening lines -> creates 3 NEW alerts for testing Confirm, Escalate, Dismiss
    up = client.post(
        "/api/v1/recordings/upload",
        headers=admin_hdr,
        files={"file": ("review_test.wav", _wav_bytes(), "audio/wav")},
        data={
            "title": "Review Queue Audio",
            "manual_transcript": (
                "Hello brother how are you\n"
                "I will kill him tonight at the gate\n"
                "Bring a knife tomorrow morning\n"
                "Smuggle a mobile inside the ward tonight"
            ),
        },
    )
    assert up.status_code == 201, up.text
    rec_id = up.json()["id"]

    alerts = client.get("/api/v1/alerts", headers=officer_hdr).json()
    assert len(alerts) == 3
    a1, a2, a3 = alerts[0], alerts[1], alerts[2]

    # Verify audio & surrounding transcript are accessible on alert detail
    detail = client.get(f"/api/v1/alerts/{a1['id']}", headers=officer_hdr).json()
    assert detail["audio_recording_id"] == rec_id
    assert len(detail["surrounding_segments"]) >= 2

    # Unauthenticated & Constable (unauthorised) cannot view or change alerts or dashboard
    assert client.get("/api/v1/alerts").status_code == 401
    assert client.get(f"/api/v1/alerts/{a1['id']}").status_code == 401
    assert client.patch(f"/api/v1/alerts/{a1['id']}", json={"status": "CONFIRMED", "officer_remarks": "test"}).status_code == 401

    assert client.get("/api/v1/alerts", headers=con_hdr).status_code == 403
    assert client.get(f"/api/v1/alerts/{a1['id']}", headers=con_hdr).status_code == 403
    assert client.patch(f"/api/v1/alerts/{a1['id']}", headers=con_hdr, json={"status": "CONFIRMED", "officer_remarks": "test"}).status_code == 403
    assert client.get("/api/v1/dashboard/overview", headers=con_hdr).status_code == 403

    with pytest.raises(WebSocketDisconnect) as ws_exc:
        with client.websocket_connect(f"/api/v1/ws/alerts?token={con_tok}"):
            pass
    assert ws_exc.value.code == 4403

    # Auditor (view-only) can view alert but cannot modify decision
    assert client.get(f"/api/v1/alerts/{a1['id']}", headers=auditor_hdr).status_code == 200
    assert client.patch(f"/api/v1/alerts/{a1['id']}", headers=auditor_hdr, json={"status": "CONFIRMED", "officer_remarks": "nope"}).status_code == 403

    # Dashboard shows all 3 pending before review
    dash_before = client.get("/api/v1/dashboard/overview", headers=officer_hdr).json()
    assert dash_before["metrics"]["pending_officer_reviews"] == 3
    assert len(dash_before["pending_review_items"]) == 3

    # Reason is required for decision
    no_reason = client.patch(
        f"/api/v1/alerts/{a1['id']}",
        headers=officer_hdr,
        json={"status": "CONFIRMED", "officer_remarks": ""},
    )
    assert no_reason.status_code == 400

    # Officer Confirms a1, Escalates a2, Dismisses a3 with short reasons
    c_res = client.patch(
        f"/api/v1/alerts/{a1['id']}",
        headers=officer_hdr,
        json={"status": "CONFIRMED", "officer_remarks": "Confirmed threat cue against audio"},
    )
    assert c_res.status_code == 200, c_res.text

    e_res = client.patch(
        f"/api/v1/alerts/{a2['id']}",
        headers=officer_hdr,
        json={"status": "ESCALATED", "officer_remarks": "Needs senior review for weapon mention"},
    )
    assert e_res.status_code == 200, e_res.text

    d_res = client.patch(
        f"/api/v1/alerts/{a3['id']}",
        headers=officer_hdr,
        json={"status": "DISMISSED", "officer_remarks": "Dismissed after checking speaker context"},
    )
    assert d_res.status_code == 200, d_res.text

    # Re-fetch after simulated page refresh: decision, officer_id, reason & timestamp persist
    refreshed = client.get(f"/api/v1/alerts/{a1['id']}", headers=officer_hdr).json()
    assert refreshed["status"] == "CONFIRMED"
    assert refreshed["officer_remarks"] == "Confirmed threat cue against audio"
    last_hist = refreshed["history"][-1]
    assert last_hist["officer_id"] == officer_id
    assert last_hist["decision"] == "CONFIRMED"
    assert last_hist["reason"] == "Confirmed threat cue against audio"
    assert last_hist["timestamp"]

    # Dashboard pending queue no longer contains reviewed alerts
    dash_after = client.get("/api/v1/dashboard/overview", headers=officer_hdr).json()
    assert dash_after["metrics"]["pending_officer_reviews"] == 0
    assert dash_after["pending_review_items"] == []

    # Never auto-dispatch a constable or create visit notifications
    with SessionLocal() as db:
        assert db.query(Assignment).count() == 0
        assert db.query(Notification).count() == 0
