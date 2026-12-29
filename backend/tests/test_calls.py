"""Automated tests for 2-phone WebRTC visit call signaling & live AI analysis."""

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
    db_file = tmp_path / "test_calls.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"
    os.environ["INTEGRATION_API_KEY"] = "test-integration-secret-key"

    from app.core.config import get_settings

    get_settings.cache_clear()

    from app.cli import create_super_admin
    from app.core.database import Base, engine
    from app.main import app

    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    assert create_super_admin("super@example.gov.in", "SuperSecret@2026!", "Super Admin", "HQ") == 0

    with TestClient(app) as c:
        yield c


def _login(client: TestClient, email: str, password: str) -> str:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _setup_assignment(client: TestClient, admin_hdr: dict) -> dict:
    now = datetime.now(timezone.utc)
    start = (now + timedelta(hours=1)).replace(second=0, microsecond=0)

    p = client.post(
        "/api/v1/visit-prisoners",
        headers=admin_hdr,
        json={"prisoner_code": "KPR-C1", "full_name": "Kiran M", "block_ward": "A", "cell_number": "01"},
    ).json()
    v = client.post(
        "/api/v1/visitors",
        headers=admin_hdr,
        json={
            "visitor_code": "VIS-C1",
            "full_name": "Ravi M",
            "phone": "9900112233",
            "relationship_type": "Brother",
            "id_proof_type": "Aadhaar",
            "id_proof_number": "1234-5678-9012",
        },
    ).json()
    c = client.post(
        "/api/v1/constables",
        headers=admin_hdr,
        json={
            "constable_code": "CON-C1",
            "full_name": "Suresh K",
            "badge_number": "BG-C1",
            "phone": "9800112233",
            "email": "conc1@example.gov.in",
            "password": "Constable@2026!",
        },
    ).json()
    client.post(
        "/api/v1/duty-shifts",
        headers=admin_hdr,
        json={
            "constable_id": c["id"],
            "start_time": (now - timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=8)).isoformat(),
        },
    )
    r = client.post("/api/v1/rooms", headers=admin_hdr, json={"room_number": "MR-C1", "location": "Wing A"}).json()
    asn = client.post(
        "/api/v1/assignments",
        headers=admin_hdr,
        json={
            "prisoner_id": p["id"],
            "visitor_id": v["id"],
            "constable_id": c["id"],
            "room_id": r["id"],
            "start_time": start.isoformat(),
            "duration_minutes": 30,
            "idempotency_key": uuid.uuid4().hex,
        },
    ).json()
    return asn


def test_call_join_links_signaling_analysis_and_stop(client: TestClient):
    admin_tok = _login(client, "super@example.gov.in", "SuperSecret@2026!")
    admin_hdr = {"Authorization": f"Bearer {admin_tok}"}
    asn = _setup_assignment(client, admin_hdr)
    con_tok = _login(client, "conc1@example.gov.in", "Constable@2026!")
    con_hdr = {"Authorization": f"Bearer {con_tok}"}

    # RBAC: unauthenticated and constable cannot generate call join links
    assert client.post(f"/api/v1/calls/{asn['id']}/join-links").status_code == 401
    assert client.post(f"/api/v1/calls/{asn['id']}/join-links", headers=con_hdr).status_code == 403

    # Admin generates signed prisoner & visitor join links
    links_res = client.post(f"/api/v1/calls/{asn['id']}/join-links", headers=admin_hdr)
    assert links_res.status_code == 200, links_res.text
    links = links_res.json()
    p_tok = links["prisoner_token"]
    v_tok = links["visitor_token"]

    # Wrong assignment rejected for call token
    assert client.get(f"/api/v1/calls/nonexistent/state?token={p_tok}").status_code == 404

    # Call token state hides transcript history and extra PII
    p_state = client.get(f"/api/v1/calls/{asn['id']}/state?token={p_tok}").json()
    assert p_state["role"] == "prisoner"
    assert p_state["items"] == []
    assert "visitor_relationship" not in p_state["assignment"]

    # Signaling relay between prisoner & visitor + live transcript push to monitor
    with client.websocket_connect(f"/api/v1/ws/call/{asn['id']}?role=monitor&token={admin_tok}") as ws_mon:
        assert ws_mon.receive_json()["type"] == "call.state"

        with client.websocket_connect(f"/api/v1/ws/call/{asn['id']}?role=prisoner&token={p_tok}") as ws_p:
            # Consume initial call.state
            assert ws_p.receive_json()["type"] == "call.state"
            assert ws_mon.receive_json()["prisoner_connected"] is True

            with client.websocket_connect(f"/api/v1/ws/call/{asn['id']}?role=visitor&token={v_tok}") as ws_v:
                v_state = ws_v.receive_json()
                assert v_state["type"] == "call.state"
                assert v_state["call_status"] == "CALL_ACTIVE"

                # Drain call.state/peer.joined on prisoner
                got_joined = False
                for _ in range(3):
                    msg = ws_p.receive_json()
                    if msg["type"] == "peer.joined" and msg["role"] == "visitor":
                        got_joined = True
                        break
                assert got_joined

                # Prisoner sends SDP offer -> Visitor receives it
                ws_p.send_json({"type": "webrtc.offer", "sdp": {"type": "offer", "sdp": "v=0-test"}})
                offer_msg = ws_v.receive_json()
                assert offer_msg["type"] == "webrtc.offer"
                assert offer_msg["from"] == "prisoner"
                assert offer_msg["sdp"]["sdp"] == "v=0-test"

                # Visitor sends SDP answer -> Prisoner receives it
                ws_v.send_json({"type": "webrtc.answer", "sdp": {"type": "answer", "sdp": "v=0-ans"}})
                ans_msg = ws_p.receive_json()
                assert ans_msg["type"] == "webrtc.answer"
                assert ans_msg["from"] == "visitor"

                # Analyze a direct threat statement via prisoner call token
                threat = client.post(
                    f"/api/v1/calls/{asn['id']}/analyze-text?token={p_tok}",
                    json={"text": "I will kill him tomorrow night", "language": "en"},
                )
                assert threat.status_code == 200, threat.text
                t_item = threat.json()["item"]
                assert t_item["segment"]["speaker_label"].startswith("Prisoner (Mobile 1)")
                assert t_item["alert"] is not None

                # Monitor receives live transcript event with alert
                found_tx = False
                for _ in range(6):
                    m = ws_mon.receive_json()
                    if m.get("type") == "call.transcript":
                        assert m["item"]["alert"]["alert_code"] == t_item["alert"]["alert_code"]
                        found_tx = True
                        break
                assert found_tx

    # Admin state returns persisted transcript & assignment details
    adm_state = client.get(f"/api/v1/calls/{asn['id']}/state", headers=admin_hdr).json()
    assert len(adm_state["items"]) == 1
    assert adm_state["assignment"]["visitor_relationship"] == "Brother"

    # Stop call session
    stopped = client.post(f"/api/v1/calls/{asn['id']}/stop", headers=admin_hdr)
    assert stopped.status_code == 200
    assert stopped.json()["status"] == "STOPPED"
