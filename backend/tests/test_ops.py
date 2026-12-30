"""Automated tests for Part 2 operational automation endpoints."""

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
    db_file = tmp_path / "test_ops.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"
    os.environ["MAX_FAMILY_VISITS_PER_WEEK"] = "2"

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


def _seed(client: TestClient, hdr: dict):
    t0 = (datetime.now(timezone.utc) + timedelta(days=1)).replace(hour=4, minute=30, second=0, microsecond=0)
    p1 = client.post(
        "/api/v1/visit-prisoners",
        headers=hdr,
        json={"prisoner_code": "KPR-O1", "full_name": "Arjun Rao", "age": 30, "gender": "Male", "block_ward": "B1", "cell_number": "12"},
    ).json()
    p2 = client.post(
        "/api/v1/visit-prisoners",
        headers=hdr,
        json={"prisoner_code": "KPR-O2", "full_name": "Vikram Shetty", "age": 34, "gender": "Male", "block_ward": "B2", "cell_number": "04"},
    ).json()
    vf = client.post(
        "/api/v1/visitors",
        headers=hdr,
        json={"visitor_code": "VIS-F1", "full_name": "Meera Rao", "phone": "9800000001", "relationship_type": "Sister", "id_proof_type": "Aadhaar", "id_proof_number": "111122223333"},
    ).json()
    vl = client.post(
        "/api/v1/visitors",
        headers=hdr,
        json={"visitor_code": "VIS-L1", "full_name": "Adv. Suresh", "phone": "9800000002", "relationship_type": "Legal Advocate", "id_proof_type": "BarID", "id_proof_number": "KAR-99"},
    ).json()
    c1 = client.post(
        "/api/v1/constables",
        headers=hdr,
        json={"constable_code": "CON-O1", "full_name": "Ramesh Naik", "badge_number": "BG-201", "phone": "9900000001", "email": "o1@example.gov.in", "password": "Constable@2026!"},
    ).json()
    c2 = client.post(
        "/api/v1/constables",
        headers=hdr,
        json={"constable_code": "CON-O2", "full_name": "Mahesh K", "badge_number": "BG-202", "phone": "9900000002", "email": "o2@example.gov.in", "password": "Constable@2026!"},
    ).json()
    for c in (c1, c2):
        client.post(
            "/api/v1/duty-shifts",
            headers=hdr,
            json={
                "constable_id": c["id"],
                "start_time": (t0 - timedelta(hours=2)).isoformat(),
                "end_time": (t0 + timedelta(hours=10)).isoformat(),
            },
        )
    r1 = client.post("/api/v1/rooms", headers=hdr, json={"room_number": "MR-10", "location": "Block A"}).json()
    r2 = client.post("/api/v1/rooms", headers=hdr, json={"room_number": "MR-11", "location": "Block B"}).json()
    return {"t0": t0, "p1": p1, "p2": p2, "vf": vf, "vl": vl, "c1": c1, "c2": c2, "r1": r1, "r2": r2}


def test_smart_suggest_gate_pass_and_sla(client: TestClient):
    hdr = _auth(client, "super@example.gov.in", "SuperSecret@2026!")
    con2_hdr = None
    d = _seed(client, hdr)
    con1_hdr = _auth(client, "o1@example.gov.in", "Constable@2026!")
    con2_hdr = _auth(client, "o2@example.gov.in", "Constable@2026!")

    # Book 1 assignment for c1 earlier in the day so c2 is fresher for auto-allotment
    b1 = client.post(
        "/api/v1/assignments",
        headers=hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["vf"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
            "start_time": d["t0"].isoformat(), "duration_minutes": 30,
            "visit_purpose": "Family medical welfare update",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert b1.status_code == 201, b1.text
    asn = b1.json()
    assert asn["visit_purpose"] == "Family medical welfare update"

    # Smart auto-allotment (visits_router.py) should rank c2 ahead of c1 (0 escorts today vs 1)
    sug = client.get(
        "/api/v1/assignments/auto-recommend",
        headers=hdr,
        params={
            "start_time": (d["t0"] + timedelta(hours=2)).isoformat(),
            "duration_minutes": 30,
        },
    )
    assert sug.status_code == 200
    assert sug.json()["recommended_constable"]["id"] == d["c2"]["id"]

    # Gate pass issuance + check-in notifies assigned constable c1
    gp = client.post(f"/api/v1/assignments/{asn['id']}/gate-pass", headers=hdr)
    assert gp.status_code == 200
    token = gp.json()["gate_pass_token"]
    assert token.startswith("GP-")

    # Gate pass requires authenticated officer/guard access (no unauthenticated PII leak)
    assert client.get("/api/v1/gate-pass/info", params={"token": token}).status_code == 401
    assert client.post("/api/v1/gate-pass/checkin", params={"token": token}).status_code == 401

    info = client.get("/api/v1/gate-pass/info", headers=hdr, params={"token": token})
    assert info.status_code == 200
    assert info.json()["visitor_checked_in_at"] is None

    chk = client.post("/api/v1/gate-pass/checkin", headers=hdr, params={"token": token})
    assert chk.status_code == 200
    assert chk.json()["status"] == "CHECKED_IN"

    # Second check-in is idempotent
    chk2 = client.post("/api/v1/gate-pass/checkin", headers=hdr, params={"token": token})
    assert chk2.status_code == 200
    assert chk2.json()["status"] == "ALREADY_CHECKED_IN"

    notifs = client.get("/api/v1/notifications", headers=con1_hdr).json()
    assert any("Visitor Arrived" in n["title"] for n in notifs)
    assert not any("Visitor Arrived" in n["title"] for n in client.get("/api/v1/notifications", headers=con2_hdr).json())

    # Simulate SLA overdue by backdating updated_at directly in DB
    from app.core.database import SessionLocal
    from app.models.entities import Assignment

    with SessionLocal() as db:
        row = db.query(Assignment).filter(Assignment.id == asn["id"]).first()
        row.updated_at = datetime.now(timezone.utc) - timedelta(minutes=12)
        db.commit()

    sla = client.get("/api/v1/assignments/sla-overdue?minutes=5", headers=hdr)
    assert sla.status_code == 200
    assert sla.json()["count"] == 1
    assert sla.json()["overdue"][0]["suggested_replacement"]["constable_id"] == d["c2"]["id"]


def test_visit_quota_enforcement_and_legal_exemption(client: TestClient):
    hdr = _auth(client, "super@example.gov.in", "SuperSecret@2026!")
    d = _seed(client, hdr)

    for i in range(2):
        r = client.post(
            "/api/v1/assignments",
            headers=hdr,
            json={
                "prisoner_id": d["p1"]["id"], "visitor_id": d["vf"]["id"],
                "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
                "start_time": (d["t0"] + timedelta(hours=i)).isoformat(), "duration_minutes": 30,
                "idempotency_key": uuid.uuid4().hex,
            },
        )
        assert r.status_code == 201, r.text

    # Quota check endpoint blocks 3rd family visit
    qc = client.get(
        "/api/v1/assignments/quota-check",
        headers=hdr,
        params={"prisoner_id": d["p1"]["id"], "visitor_id": d["vf"]["id"], "start_time": (d["t0"] + timedelta(hours=3)).isoformat()},
    )
    assert qc.status_code == 200
    assert qc.json()["allowed"] is False

    # Booking service itself blocks 3rd family visit with 409
    blocked = client.post(
        "/api/v1/assignments",
        headers=hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["vf"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
            "start_time": (d["t0"] + timedelta(hours=3)).isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert blocked.status_code == 409
    assert "quota" in blocked.json()["detail"].lower()

    # Legal advocate visit is exempt!
    legal_qc = client.get(
        "/api/v1/assignments/quota-check",
        headers=hdr,
        params={"prisoner_id": d["p1"]["id"], "visitor_id": d["vl"]["id"], "start_time": (d["t0"] + timedelta(hours=3)).isoformat()},
    )
    assert legal_qc.status_code == 200
    assert legal_qc.json()["is_legal_exempt"] is True
    assert legal_qc.json()["allowed"] is True

    legal_book = client.post(
        "/api/v1/assignments",
        headers=hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["vl"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
            "start_time": (d["t0"] + timedelta(hours=3)).isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert legal_book.status_code == 201, legal_book.text


def test_exports_court_bundle_and_prisoner_360(client: TestClient):
    hdr = _auth(client, "super@example.gov.in", "SuperSecret@2026!")
    d = _seed(client, hdr)

    # Book a visit so CSV and 360° include it
    b1 = client.post(
        "/api/v1/assignments",
        headers=hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["vf"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
            "start_time": d["t0"].isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert b1.status_code == 201

    csv_res = client.get("/api/v1/reports/daily-register-export", headers=hdr)
    assert csv_res.status_code == 200
    assert "text/csv" in csv_res.headers["content-type"]
    assert b1.json()["assignment_code"] in csv_res.text

    # Create a recording with Kannada + XSS-like characters to test escaping in court bundle HTML
    from app.core.database import SessionLocal
    from app.models.entities import Recording, TranscriptSegment

    with SessionLocal() as db:
        rec = Recording(
            reference_code="REC-TEST-360",
            title="Kannada Test <Call>",
            original_filename="test.wav",
            storage_key="missing.wav",
            duration_seconds=12.0,
            integrity_hash_sha256="abc123def456",
            prisoner_id=d["p1"]["id"],
            processing_status="COMPLETED",
        )
        db.add(rec)
        db.flush()
        db.add(
            TranscriptSegment(
                recording_id=rec.id,
                segment_index=0,
                start_time_sec=0.0,
                end_time_sec=5.0,
                speaker_label="Speaker 1",
                language_label="kn",
                text="ನಮಸ್ಕಾರ <script>alert(1)</script>",
            )
        )
        db.commit()
        rec_id = rec.id

    bundle = client.get(f"/api/v1/reports/court-bundle/{rec_id}", headers=hdr)
    assert bundle.status_code == 200
    assert "ನಮಸ್ಕಾರ" in bundle.text
    assert "<script>" not in bundle.text
    assert "&lt;script&gt;" in bundle.text
    assert "abc123def456" in bundle.text

    dossier = client.get(f"/api/v1/prisoners/{d['p1']['id']}/360", headers=hdr)
    assert dossier.status_code == 200
    body = dossier.json()
    assert body["prisoner"]["prisoner_code"] == "KPR-O1"
    assert len(body["visits"]) == 1
    assert len(body["recordings"]) == 1
