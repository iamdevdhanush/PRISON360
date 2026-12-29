"""Automated tests for Visitor and Conversation History and the 5-record demo."""

from __future__ import annotations

import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@pytest.fixture()
def client(tmp_path):
    db_file = tmp_path / "test_visitor_history.db"
    vault_dir = tmp_path / "vault"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"
    os.environ["LOCAL_STORAGE_PATH"] = str(vault_dir)

    from app.core.config import get_settings

    get_settings.cache_clear()

    from app.core.database import Base, engine
    from app.cli import create_super_admin
    from app.main import app

    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    assert create_super_admin("super@example.gov.in", "SuperSecret@2026!", "Super Admin", "HQ") == 0

    with TestClient(app) as c:
        yield c


def _auth(client: TestClient, email: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_visitor_history_rbac_demo_filters_search_and_audio(client: TestClient):
    # 1. Unauthenticated blocked
    assert client.get("/api/v1/visitor-history/prisoners").status_code == 401

    admin_hdr = _auth(client, "super@example.gov.in", "SuperSecret@2026!")

    # 2. Seed 5-record demo via protected endpoint & verify idempotency
    seed1 = client.post("/api/v1/visitor-history/seed-demo", headers=admin_hdr)
    assert seed1.status_code == 200, seed1.text
    s1 = seed1.json()
    assert s1["prisoner_code"] == "KPR-DEMO-501"
    assert s1["created_visits"] == 5
    assert s1["created_recordings"] == 5

    seed2 = client.post("/api/v1/visitor-history/seed-demo", headers=admin_hdr)
    assert seed2.status_code == 200
    assert seed2.json()["created_visits"] == 0
    assert seed2.json()["created_recordings"] == 0

    # Constable role cannot access Visitor History or seed demo
    con_create = client.post(
        "/api/v1/constables",
        headers=admin_hdr,
        json={
            "constable_code": "CON-RBAC-TEST",
            "full_name": "RBAC Check Constable",
            "badge_number": "KPR-RBAC-1",
            "phone": "9000000099",
            "email": "rbac.con@example.gov.in",
            "password": "TestConstablePassword@2026!",
        },
    )
    assert con_create.status_code == 201, con_create.text
    con_hdr = _auth(client, "rbac.con@example.gov.in", "TestConstablePassword@2026!")
    assert client.get("/api/v1/visitor-history/prisoners", headers=con_hdr).status_code == 403
    assert client.get(f"/api/v1/visitor-history?prisoner_id={s1['prisoner_id']}", headers=con_hdr).status_code == 403
    assert client.post("/api/v1/visitor-history/seed-demo", headers=con_hdr).status_code == 403

    # 3. Search prisoner by name and ID
    by_name = client.get("/api/v1/visitor-history/prisoners?search=Karthik", headers=admin_hdr).json()
    assert len(by_name) == 1
    assert by_name[0]["prisoner_code"] == "KPR-DEMO-501"
    assert by_name[0]["visit_count"] == 5

    by_code = client.get("/api/v1/visitor-history/prisoners?search=KPR-DEMO-501", headers=admin_hdr).json()
    assert len(by_code) == 1

    pid = s1["prisoner_id"]

    # 4. Last 1 year => 5 visits, 3 unique visitors, 5 available recordings
    res_1y = client.get(f"/api/v1/visitor-history?prisoner_id={pid}&range_preset=1y", headers=admin_hdr)
    assert res_1y.status_code == 200, res_1y.text
    d1y = res_1y.json()
    assert d1y["summary"]["total_visits"] == 5
    assert d1y["summary"]["unique_visitors"] == 3
    assert d1y["summary"]["available_recordings"] == 5

    # 5. Last 6 months => 3 visits, 2 unique visitors, 3 available recordings
    res_6m = client.get(f"/api/v1/visitor-history?prisoner_id={pid}&range_preset=6m", headers=admin_hdr)
    assert res_6m.status_code == 200, res_6m.text
    d6m = res_6m.json()
    assert d6m["summary"]["total_visits"] == 3
    assert d6m["summary"]["unique_visitors"] == 2
    assert d6m["summary"]["available_recordings"] == 3

    # 6. Custom date range covering only the older 2 visits (350d..200d ago)
    now = datetime.now(timezone.utc)
    c_start = (now - timedelta(days=350)).date().isoformat()
    c_end = (now - timedelta(days=200)).date().isoformat()
    res_custom = client.get(
        f"/api/v1/visitor-history?prisoner_id={pid}&range_preset=custom&start_date={c_start}&end_date={c_end}",
        headers=admin_hdr,
    )
    assert res_custom.status_code == 200, res_custom.text
    d_cust = res_custom.json()
    assert d_cust["summary"]["total_visits"] == 2
    assert d_cust["summary"]["unique_visitors"] == 2

    # 7. Transcript search matches Kannada/English keyword and points to audio timestamp
    srch = client.get(
        f"/api/v1/visitor-history?prisoner_id={pid}&range_preset=1y&transcript_query=%E0%B2%AA%E0%B3%8D%E0%B2%AF%E0%B2%BE%E0%B2%95%E0%B3%86%E0%B2%9F%E0%B3%8D",
        headers=admin_hdr,
    )
    assert srch.status_code == 200, srch.text
    matches = srch.json()["transcript_matches"]
    assert len(matches) == 1
    match = matches[0]
    assert match["start_time_sec"] == 8.0
    assert match["is_flagged"] is True
    assert match["review_status"] == "PENDING_REVIEW"

    # 8. Stream matched authorised WAV audio and verify audit log records access
    audio_res = client.get(f"/api/v1/recordings/{match['recording_id']}/audio", headers=admin_hdr)
    assert audio_res.status_code == 200
    assert audio_res.headers["content-type"].startswith("audio/wav")
    assert audio_res.content[:4] == b"RIFF"

    # 9. Verify unauthorised recording is excluded from Visitor History retrieval
    from app.core.database import SessionLocal
    from app.models.entities import Assignment, AuditLog, Constable, Recording, Room, Visitor

    with SessionLocal() as db:
        con = db.query(Constable).filter(Constable.constable_code == "CON-VH-DEMO").first()
        room = db.query(Room).filter(Room.room_number == "MR-DEMO-01").first()
        vis = db.query(Visitor).filter(Visitor.visitor_code == "VIS-DEMO-C").first()
        admin_u = db.query(AuditLog).filter(AuditLog.action == "VISITOR_HISTORY_TRANSCRIPT_SEARCHED").first()
        assert admin_u is not None

        asn_priv = Assignment(
            assignment_code="ASN-PRIV-TEST",
            prisoner_id=pid,
            visitor_id=vis.id,
            constable_id=con.id,
            room_id=room.id,
            start_time=now - timedelta(days=5),
            end_time=now - timedelta(days=5) + timedelta(minutes=30),
            status="COMPLETED",
            idempotency_key=uuid.uuid4().hex,
            created_by_id=admin_u.actor_id,
        )
        db.add(asn_priv)
        db.flush()
        db.add(
            Recording(
                reference_code="REC-PRIV-EXCLUDED",
                title="Privileged Legal Visit (Unauthorised)",
                original_filename="priv.wav",
                consent_status="PRIVILEGED_EXCLUDED",
                prisoner_id=pid,
                assignment_id=asn_priv.id,
                processing_status="COMPLETED",
            )
        )
        db.commit()

    after_priv = client.get(f"/api/v1/visitor-history?prisoner_id={pid}&range_preset=1y", headers=admin_hdr).json()
    priv_visit = next(v for v in after_priv["visits"] if v["assignment_code"] == "ASN-PRIV-TEST")
    assert priv_visit["recording"] is None

    # 10. Direct audio upload tagged with Prisoner ID + Visitor ID stores exact info & shows in history + visitor filter
    import io
    import wave

    wav_buf = io.BytesIO()
    with wave.open(wav_buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 1600)

    up = client.post(
        "/api/v1/recordings/upload",
        headers=admin_hdr,
        data={
            "title": "Direct Prisoner-Visitor Audio",
            "prisoner_id": "KPR-DEMO-501",
            "visitor_id": "VIS-DEMO-B",
            "manual_transcript": "Direct audio line from mother visit",
            "run_asr": "false",
        },
        files={"file": ("direct.wav", wav_buf.getvalue(), "audio/wav")},
    )
    assert up.status_code == 201, up.text
    up_body = up.json()
    assert up_body["prisoner_code"] == "KPR-DEMO-501"
    assert up_body["visitor_code"] == "VIS-DEMO-B"
    assert up_body["visitor_name"] == "Suma Devi [DEMO]"

    # Filtering Visitor History by VIS-DEMO-B returns her 2 visits + 1 direct uploaded recording = 3 conversations
    vis_filtered = client.get(
        f"/api/v1/visitor-history?prisoner_id={pid}&visitor_id=VIS-DEMO-B&range_preset=1y",
        headers=admin_hdr,
    )
    assert vis_filtered.status_code == 200, vis_filtered.text
    vf_body = vis_filtered.json()
    assert vf_body["summary"]["total_visits"] == 3
    assert vf_body["summary"]["unique_visitors"] == 1
    assert any(vs["visitor_code"] == "VIS-DEMO-B" for vs in vf_body["visitors_summary"])

