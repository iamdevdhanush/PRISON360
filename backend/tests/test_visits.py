"""Comprehensive automated tests for Prison Visit & Constable Allotment."""

from __future__ import annotations

import os
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@pytest.fixture()
def client(tmp_path):
    db_file = tmp_path / "test_visits.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"
    os.environ["INTEGRATION_API_KEY"] = "test-integration-secret-key"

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


def _auth_header(client: TestClient, email: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _seed_entities(client: TestClient, admin_hdr: dict):
    now = datetime.now(timezone.utc)
    day_base = (now + timedelta(days=1)).replace(hour=4, minute=30, second=0, microsecond=0)  # 10:00 IST

    p1 = client.post(
        "/api/v1/visit-prisoners",
        headers=admin_hdr,
        json={"prisoner_code": "KPR-T1", "full_name": "Arjun Rao", "age": 30, "gender": "Male", "block_ward": "B1", "cell_number": "12"},
    ).json()
    p2 = client.post(
        "/api/v1/visit-prisoners",
        headers=admin_hdr,
        json={"prisoner_code": "KPR-T2", "full_name": "Vikram Shetty", "age": 34, "gender": "Male", "block_ward": "B2", "cell_number": "04"},
    ).json()

    v1 = client.post(
        "/api/v1/visitors",
        headers=admin_hdr,
        json={"visitor_code": "VIS-T1", "full_name": "Meera Rao", "phone": "9800000001", "relationship_type": "Sister", "id_proof_type": "Aadhaar", "id_proof_number": "111122223333"},
    ).json()
    v2 = client.post(
        "/api/v1/visitors",
        headers=admin_hdr,
        json={"visitor_code": "VIS-T2", "full_name": "Suresh Gowda", "phone": "9800000002", "relationship_type": "Advocate", "id_proof_type": "BarID", "id_proof_number": "KAR-9988"},
    ).json()

    c1 = client.post(
        "/api/v1/constables",
        headers=admin_hdr,
        json={"constable_code": "CON-T1", "full_name": "Ramesh Naik", "badge_number": "BG-101", "phone": "9900000001", "email": "con1@example.gov.in", "password": "Constable@2026!"},
    ).json()
    c2 = client.post(
        "/api/v1/constables",
        headers=admin_hdr,
        json={"constable_code": "CON-T2", "full_name": "Mahesh Kulkarni", "badge_number": "BG-102", "phone": "9900000002", "email": "con2@example.gov.in", "password": "Constable@2026!"},
    ).json()

    # Day shift for c1 (covers 08:00 IST to 18:00 IST)
    client.post(
        "/api/v1/duty-shifts",
        headers=admin_hdr,
        json={
            "constable_id": c1["id"],
            "start_time": (day_base - timedelta(hours=2)).isoformat(),
            "end_time": (day_base + timedelta(hours=8)).isoformat(),
        },
    )
    # Day shift for c2
    client.post(
        "/api/v1/duty-shifts",
        headers=admin_hdr,
        json={
            "constable_id": c2["id"],
            "start_time": (day_base - timedelta(hours=2)).isoformat(),
            "end_time": (day_base + timedelta(hours=8)).isoformat(),
        },
    )

    r1 = client.post("/api/v1/rooms", headers=admin_hdr, json={"room_number": "MR-1", "location": "Block A"}).json()
    r2 = client.post("/api/v1/rooms", headers=admin_hdr, json={"room_number": "MR-2", "location": "Block B"}).json()

    return {"day_base": day_base, "p1": p1, "p2": p2, "v1": v1, "v2": v2, "c1": c1, "c2": c2, "r1": r1, "r2": r2}


def test_role_access_and_records_deactivation(client: TestClient):
    # Unauthenticated blocked
    assert client.get("/api/v1/visit-prisoners").status_code == 401

    admin_hdr = _auth_header(client, "super@example.gov.in", "SuperSecret@2026!")
    data = _seed_entities(client, admin_hdr)
    con1_hdr = _auth_header(client, "con1@example.gov.in", "Constable@2026!")

    # Constable cannot access admin endpoints
    assert client.get("/api/v1/visit-prisoners", headers=con1_hdr).status_code == 403
    assert client.post("/api/v1/rooms", headers=con1_hdr, json={"room_number": "X", "location": "Y"}).status_code == 403

    # Admin cannot access constable-only endpoints
    assert client.get("/api/v1/constable/assignments", headers=admin_hdr).status_code == 403

    # Deactivate and reactivate room
    deact = client.patch(f"/api/v1/rooms/{data['r2']['id']}", headers=admin_hdr, json={"is_active": False})
    assert deact.status_code == 200
    assert deact.json()["is_active"] is False


def test_overlaps_back_to_back_past_and_overnight_shift(client: TestClient):
    admin_hdr = _auth_header(client, "super@example.gov.in", "SuperSecret@2026!")
    d = _seed_entities(client, admin_hdr)
    t0 = d["day_base"]

    # Past booking rejected
    past = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["v1"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
            "start_time": (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),
            "duration_minutes": 30, "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert past.status_code == 400

    # Book 10:00 - 10:30
    b1 = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["v1"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
            "start_time": t0.isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert b1.status_code == 201, b1.text

    # Prisoner overlap (10:15 - 10:45) with different constable & room -> 409
    ov_p = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["v2"]["id"],
            "constable_id": d["c2"]["id"], "room_id": d["r2"]["id"],
            "start_time": (t0 + timedelta(minutes=15)).isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ov_p.status_code == 409

    # Constable overlap (10:15 - 10:45) with different prisoner & room -> 409
    ov_c = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p2"]["id"], "visitor_id": d["v2"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r2"]["id"],
            "start_time": (t0 + timedelta(minutes=15)).isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ov_c.status_code == 409

    # Room overlap (10:15 - 10:45) with different prisoner & constable -> 409
    ov_r = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p2"]["id"], "visitor_id": d["v2"]["id"],
            "constable_id": d["c2"]["id"], "room_id": d["r1"]["id"],
            "start_time": (t0 + timedelta(minutes=15)).isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ov_r.status_code == 409

    # Back-to-back allowed (10:30 - 11:00) using same prisoner, constable, room
    b2 = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["v1"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
            "start_time": (t0 + timedelta(minutes=30)).isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert b2.status_code == 201, b2.text

    # Overnight shift coverage: add 22:00 - 06:00 IST shift for c1 and book at 01:00 IST next day
    night_start = t0 + timedelta(hours=12)  # 22:00 IST
    client.post(
        "/api/v1/duty-shifts",
        headers=admin_hdr,
        json={
            "constable_id": d["c1"]["id"],
            "start_time": night_start.isoformat(),
            "end_time": (night_start + timedelta(hours=8)).isoformat(),
        },
    )
    night_visit = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p2"]["id"], "visitor_id": d["v2"]["id"],
            "constable_id": d["c1"]["id"], "room_id": d["r2"]["id"],
            "start_time": (night_start + timedelta(hours=3)).isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert night_visit.status_code == 201, night_visit.text

    # Outside shift rejected
    outside = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p2"]["id"], "visitor_id": d["v2"]["id"],
            "constable_id": d["c2"]["id"], "room_id": d["r2"]["id"],
            "start_time": (night_start + timedelta(hours=3)).isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert outside.status_code == 409


def test_idempotency_and_concurrent_booking(client: TestClient):
    admin_hdr = _auth_header(client, "super@example.gov.in", "SuperSecret@2026!")
    d = _seed_entities(client, admin_hdr)
    t0 = d["day_base"]

    # Duplicate double-click with same idempotency_key -> returns same assignment
    idem = uuid.uuid4().hex
    payload = {
        "prisoner_id": d["p1"]["id"], "visitor_id": d["v1"]["id"],
        "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
        "start_time": t0.isoformat(), "duration_minutes": 30,
        "idempotency_key": idem,
    }
    r_a = client.post("/api/v1/assignments", headers=admin_hdr, json=payload)
    r_b = client.post("/api/v1/assignments", headers=admin_hdr, json=payload)
    assert r_a.status_code == 201
    assert r_b.status_code == 201
    assert r_a.json()["id"] == r_b.json()["id"]

    # Simultaneous confirm from two admins for same room at t0 + 2h -> only 1 succeeds
    t_sim = (t0 + timedelta(hours=2)).isoformat()

    def book(p_id, v_id, c_id):
        return client.post(
            "/api/v1/assignments",
            headers=admin_hdr,
            json={
                "prisoner_id": p_id, "visitor_id": v_id,
                "constable_id": c_id, "room_id": d["r2"]["id"],
                "start_time": t_sim, "duration_minutes": 30,
                "idempotency_key": uuid.uuid4().hex,
            },
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(book, d["p1"]["id"], d["v1"]["id"], d["c1"]["id"])
        f2 = pool.submit(book, d["p2"]["id"], d["v2"]["id"], d["c2"]["id"])
        codes = sorted([f1.result(), f2.result()])
    assert codes == [201, 409]


def test_lifecycle_reassign_cancel_notifications_and_integration(client: TestClient):
    admin_hdr = _auth_header(client, "super@example.gov.in", "SuperSecret@2026!")
    d = _seed_entities(client, admin_hdr)
    con1_hdr = _auth_header(client, "con1@example.gov.in", "Constable@2026!")
    con2_hdr = _auth_header(client, "con2@example.gov.in", "Constable@2026!")
    con1_token = con1_hdr["Authorization"].split(" ")[1]

    # Connect WebSocket for con1 to verify live notification delivery
    with client.websocket_connect(f"/api/v1/ws/notifications?token={con1_token}") as ws:
        booked = client.post(
            "/api/v1/assignments",
            headers=admin_hdr,
            json={
                "prisoner_id": d["p1"]["id"], "visitor_id": d["v1"]["id"],
                "constable_id": d["c1"]["id"], "room_id": d["r1"]["id"],
                "start_time": d["day_base"].isoformat(), "duration_minutes": 30,
                "idempotency_key": uuid.uuid4().hex,
            },
        )
        assert booked.status_code == 201
        asn = booked.json()

        ws_msg = ws.receive_json()
        assert ws_msg["type"] == "notification"
        assert ws_msg["notification"]["assignment_id"] == asn["id"]

    # con2 cannot see or acknowledge con1's assignment
    assert len(client.get("/api/v1/constable/assignments", headers=con2_hdr).json()) == 0
    assert client.post(f"/api/v1/constable/assignments/{asn['id']}/acknowledge", headers=con2_hdr).status_code == 403

    # Invalid skip ASSIGNED -> COMPLETED rejected
    assert client.post(f"/api/v1/constable/assignments/{asn['id']}/complete", headers=con1_hdr).status_code == 400

    # con1 acknowledges
    ack = client.post(f"/api/v1/constable/assignments/{asn['id']}/acknowledge", headers=con1_hdr)
    assert ack.status_code == 200
    assert ack.json()["status"] == "ACKNOWLEDGED"

    # Reassign from c1/r1 to c2/r2 -> keeps same ID, resets to ASSIGNED, notifies both
    reassigned = client.post(
        f"/api/v1/assignments/{asn['id']}/reassign",
        headers=admin_hdr,
        json={"constable_id": d["c2"]["id"], "room_id": d["r2"]["id"], "reason": "Constable emergency"},
    )
    assert reassigned.status_code == 200
    assert reassigned.json()["id"] == asn["id"]
    assert reassigned.json()["status"] == "ASSIGNED"

    # Offline con2 logs in / fetches notifications and sees reassignment notification
    con2_notifs = client.get("/api/v1/notifications", headers=con2_hdr).json()
    assert len(con2_notifs) >= 1
    assert con2_notifs[0]["is_read"] is False

    # con2 completes full lifecycle: ASSIGNED -> ACKNOWLEDGED -> ARRIVED_AT_ROOM -> COMPLETED
    assert client.post(f"/api/v1/constable/assignments/{asn['id']}/acknowledge", headers=con2_hdr).json()["status"] == "ACKNOWLEDGED"
    assert client.post(f"/api/v1/constable/assignments/{asn['id']}/arrive", headers=con2_hdr).json()["status"] == "ARRIVED_AT_ROOM"
    comp = client.post(f"/api/v1/constable/assignments/{asn['id']}/complete", headers=con2_hdr)
    assert comp.status_code == 200
    assert comp.json()["status"] == "COMPLETED"

    # Cannot cancel completed assignment
    assert client.post(
        f"/api/v1/assignments/{asn['id']}/cancel",
        headers=admin_hdr,
        json={"reason": "Too late"},
    ).status_code == 400

    # Completed frees resources -> can rebook same slot
    rebook = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": d["p1"]["id"], "visitor_id": d["v1"]["id"],
            "constable_id": d["c2"]["id"], "room_id": d["r2"]["id"],
            "start_time": d["day_base"].isoformat(), "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert rebook.status_code == 201
    rebook_id = rebook.json()["id"]

    # Cancel rebooked assignment
    cancelled = client.post(
        f"/api/v1/assignments/{rebook_id}/cancel",
        headers=admin_hdr,
        json={"reason": "Visitor cancelled"},
    )
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "CANCELLED"

    # Integration endpoint checks
    assert client.get(f"/api/integration/assignments/{asn['id']}").status_code == 401
    integ = client.get(
        f"/api/integration/assignments/{asn['id']}",
        headers={"X-API-Key": "test-integration-secret-key"},
    )
    assert integ.status_code == 200
    body = integ.json()
    assert set(body.keys()) == {
        "assignmentId", "prisonerId", "visitorId", "constableId", "roomId", "status", "startTime", "endTime"
    }
    assert body["status"] == "COMPLETED"
