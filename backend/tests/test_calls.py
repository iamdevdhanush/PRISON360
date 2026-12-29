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


def test_live_call_chunks_preserve_surrounding_dialogue_context(client: TestClient):
    import io
    import wave
    from unittest.mock import patch
    from app.core.database import SessionLocal
    from app.models.entities import Detection
    from app.services.asr_adapter import ASRResult, ASRSegment

    admin_tok = _login(client, "super@example.gov.in", "SuperSecret@2026!")
    admin_hdr = {"Authorization": f"Bearer {admin_tok}"}
    asn = _setup_assignment(client, admin_hdr)
    links = client.post(f"/api/v1/calls/{asn['id']}/join-links", headers=admin_hdr).json()
    p_tok = links["prisoner_token"]
    v_tok = links["visitor_token"]

    wb = io.BytesIO()
    with wave.open(wb, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x10\x00" * 8000)
    wav_bytes = wb.getvalue()

    class _StubASR:
        def __init__(self, text: str, lang: str):
            self._res = ASRResult(
                status="COMPLETED",
                engine="stub-asr",
                note="ok",
                segments=[ASRSegment(start_time_sec=0.0, end_time_sec=3.5, text=text, detected_language=lang)],
            )

        def transcribe_file(self, _path, language=None):
            return self._res

    # Chunk 1 sets hypothetical movie context
    with patch("app.api.call_router.get_asr_adapter", return_value=_StubASR("In the movie last night it was a dialogue", "en")):
        c1 = client.post(
            f"/api/v1/calls/{asn['id']}/chunk?token={p_tok}",
            data={"speaker_role": "prisoner", "language": "en", "start_time_sec": "0.0"},
            files={"file": ("c1.wav", wav_bytes, "audio/wav")},
        )
        assert c1.status_code == 200, c1.text

    # Chunk 2 uses trigger words; classifier must receive Chunk 1 as surrounding_context
    with patch("app.api.call_router.get_asr_adapter", return_value=_StubASR("I will kill him tomorrow", "en")):
        c2 = client.post(
            f"/api/v1/calls/{asn['id']}/chunk?token={v_tok}",
            data={"speaker_role": "visitor", "language": "en", "start_time_sec": "4.0"},
            files={"file": ("c2.wav", wav_bytes, "audio/wav")},
        )
        assert c2.status_code == 200, c2.text
        item2 = c2.json()["items"][0]
        assert item2["detection"]["context_classification"] == "HYPOTHETICAL"
        assert item2["alert"] is None

    with SessionLocal() as db:
        det = db.query(Detection).filter(Detection.id == item2["detection"]["id"]).first()
        assert "In the movie last night" in (det.surrounding_context or "")


def test_realtime_alerts_dedup_reconnect_and_latency(client: TestClient):
    """Verify /ws/alerts live delivery + latency, call_id/surrounding transcript, deduplication, and missed-alert recovery."""
    import io
    import time
    import wave
    from unittest.mock import patch
    from app.services.asr_adapter import ASRResult, ASRSegment

    admin_tok = _login(client, "super@example.gov.in", "SuperSecret@2026!")
    admin_hdr = {"Authorization": f"Bearer {admin_tok}"}
    asn = _setup_assignment(client, admin_hdr)
    links = client.post(f"/api/v1/calls/{asn['id']}/join-links", headers=admin_hdr).json()
    p_tok = links["prisoner_token"]

    wb = io.BytesIO()
    with wave.open(wb, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x10\x00" * 8000)
    wav_bytes = wb.getvalue()

    class _Stub:
        def __init__(self, text: str):
            self._res = ASRResult(
                status="COMPLETED",
                engine="stub-asr",
                note="ok",
                segments=[ASRSegment(start_time_sec=0.0, end_time_sec=4.0, text=text, detected_language="en")],
            )

        def transcribe_file(self, _path, language=None):
            return self._res

    # Turn 1: routine context before flagged statement
    with patch("app.api.call_router.get_asr_adapter", return_value=_Stub("Did you meet the clerk outside?")):
        client.post(
            f"/api/v1/calls/{asn['id']}/chunk?token={p_tok}",
            data={"speaker_role": "prisoner", "language": "en", "start_time_sec": "0.0"},
            files={"file": ("t1.wav", wav_bytes, "audio/wav")},
        )

    # Connect authorised officer to /ws/alerts and measure live delivery latency for Turn 2 flagged statement
    with client.websocket_connect(f"/api/v1/ws/alerts?token={admin_tok}") as ws_alerts:
        t_start = time.perf_counter()
        with patch("app.api.call_router.get_asr_adapter", return_value=_Stub("I will kill him tonight at the gate")):
            res2 = client.post(
                f"/api/v1/calls/{asn['id']}/chunk?token={p_tok}",
                data={"speaker_role": "prisoner", "language": "en", "start_time_sec": "5.0"},
                files={"file": ("t2.wav", wav_bytes, "audio/wav")},
            )
            assert res2.status_code == 200, res2.text

        ws_msg = ws_alerts.receive_json()
        delay_ms = round((time.perf_counter() - t_start) * 1000, 2)
        print(f"OBSERVED_LIVE_ALERT_DELAY_MS={delay_ms}")

        assert ws_msg["event"] == "alert.created"
        payload = ws_msg["data"]
        assert payload["call_id"].startswith("CALL-")
        assert payload["timestamp_sec"] == 5.0
        assert payload["category_name"]
        assert payload["priority"] == "CRITICAL"
        assert "Did you meet the clerk outside?" in payload["surrounding_context"]

    # Duplicate check: re-submitting identical segment at exact same timestamp must NOT create a second alert
    with patch("app.api.call_router.get_asr_adapter", return_value=_Stub("I will kill him tonight at the gate")):
        dup_res = client.post(
            f"/api/v1/calls/{asn['id']}/chunk?token={p_tok}",
            data={"speaker_role": "prisoner", "language": "en", "start_time_sec": "5.0"},
            files={"file": ("t2_dup.wav", wav_bytes, "audio/wav")},
        )
        assert dup_res.status_code == 200
        assert dup_res.json()["items"][0]["alert"] is None

    # Disconnect -> new flagged segment arrives while offline -> reconnect & fetch missed alert
    with patch("app.api.call_router.get_asr_adapter", return_value=_Stub("Bring a knife tomorrow morning")):
        missed_res = client.post(
            f"/api/v1/calls/{asn['id']}/chunk?token={p_tok}",
            data={"speaker_role": "prisoner", "language": "en", "start_time_sec": "10.0"},
            files={"file": ("t3.wav", wav_bytes, "audio/wav")},
        )
        assert missed_res.status_code == 200
        missed_code = missed_res.json()["items"][0]["alert"]["alert_code"]

    with client.websocket_connect(f"/api/v1/ws/alerts?token={admin_tok}"):
        alerts = client.get("/api/v1/alerts", headers=admin_hdr).json()
        assert len(alerts) == 2
        codes = {a["alert_code"] for a in alerts}
        assert missed_code in codes
        target = next(a for a in alerts if a["alert_code"] != missed_code)
        assert target["call_id"].startswith("CALL-")
        assert len(target["surrounding_segments"]) >= 2
        assert any(s["is_target"] for s in target["surrounding_segments"])


