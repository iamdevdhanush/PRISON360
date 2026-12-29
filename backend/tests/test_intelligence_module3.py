"""Automated tests for Module 3: Reusable AI-Based Conversation Intelligence."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@pytest.fixture()
def client(tmp_path):
    db_file = tmp_path / "test_intel_m3.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"

    from app.core.config import get_settings

    get_settings.cache_clear()

    from app.cli import create_super_admin
    from app.core.database import Base, engine
    from app.main import app

    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    assert create_super_admin("admin-m3@example.gov.in", "SuperSecret@2026!", "Admin M3", "HQ") == 0

    with TestClient(app) as c:
        yield c


def _login(client: TestClient, email: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_module3_batch_incremental_schema_and_unavailable(client: TestClient, monkeypatch):
    hdr = _login(client, "admin-m3@example.gov.in", "SuperSecret@2026!")

    # Batch analysis preserving original text + translation + context suppression
    res = client.post(
        "/api/v1/intelligence/analyze-batch",
        headers=hdr,
        json={
            "conversation_id": "conv-001",
            "segments": [
                {
                    "segment_id": "s1",
                    "original_text": "Hello, how is everyone at home?",
                    "language": "en",
                    "start_timestamp": 0.0,
                    "end_timestamp": 3.0,
                },
                {
                    "segment_id": "s2",
                    "original_text": "I will kill him tomorrow night",
                    "translated_text": "I will kill him tomorrow night",
                    "language": "en",
                    "start_timestamp": 3.0,
                    "end_timestamp": 7.0,
                },
                {
                    "segment_id": "s3",
                    "original_text": "ನಾಳೆ ರಾತ್ರಿ ಅವನನ್ನು ಕೊಲ್ಲುತ್ತೇನೆ",
                    "translated_text": "Tomorrow night I will kill him",
                    "language": "kn",
                    "start_timestamp": 7.0,
                    "end_timestamp": 11.0,
                },
                {
                    "segment_id": "s4",
                    "original_text": "In the movie he said I will kill you just joking",
                    "language": "en",
                    "start_timestamp": 11.0,
                    "end_timestamp": 15.0,
                },
            ],
        },
    )
    assert res.status_code == 200, res.text
    items = res.json()
    assert len(items) == 4

    required_keys = {
        "conversation_id",
        "segment_id",
        "original_text",
        "language",
        "start_timestamp",
        "end_timestamp",
        "category",
        "review_priority",
        "confidence",
        "explanation",
        "review_status",
    }
    for it in items:
        assert required_keys.issubset(it.keys())
        assert it["review_priority"] in {"Low", "Medium", "High", "Critical"}

    # Routine & movie-joke suppressed
    assert items[0]["category"] == "Normal conversation"
    assert items[3]["review_status"] == "AUTO_ROUTINE"

    # Direct English and Kannada threats flagged & original script preserved
    assert items[1]["category"] == "Threatening language"
    assert items[1]["review_status"] == "PENDING_REVIEW"
    assert items[2]["original_text"] == "ನಾಳೆ ರಾತ್ರಿ ಅವನನ್ನು ಕೊಲ್ಲುತ್ತೇನೆ"
    assert items[2]["translated_text"] == "Tomorrow night I will kill him"
    assert items[2]["language"] == "kn"
    assert items[2]["review_status"] == "PENDING_REVIEW"

    # Incremental live analysis endpoint
    inc = client.post(
        "/api/v1/intelligence/analyze-segment",
        headers=hdr,
        json={
            "conversation_id": "live-001",
            "segment": {"segment_id": "l1", "original_text": "Bring a knife at the gate tonight", "start_timestamp": 10, "end_timestamp": 14},
            "previous_segments": ["Keep quiet", "Don't tell anyone"],
        },
    )
    assert inc.status_code == 200
    assert inc.json()["review_status"] == "PENDING_REVIEW"

    # Honest 503 when classifier is unavailable (never fabricate scores)
    from app.api import intelligence_router

    monkeypatch.setattr(intelligence_router, "get_contextual_classifier", lambda: None)
    unavail = client.post(
        "/api/v1/intelligence/analyze-segment",
        headers=hdr,
        json={
            "conversation_id": "live-002",
            "segment": {"original_text": "Test unavailable model", "start_timestamp": 0, "end_timestamp": 2},
        },
    )
    assert unavail.status_code == 503


def test_module3_officer_review_confirm_dismiss_correct(client: TestClient):
    hdr = _login(client, "admin-m3@example.gov.in", "SuperSecret@2026!")

    # Create a real detection via existing recording upload w/ manual transcript
    import io
    import wave

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 8000)

    up = client.post(
        "/api/v1/recordings/upload",
        headers=hdr,
        files={"file": ("m3_test.wav", buf.getvalue(), "audio/wav")},
        data={
            "title": "M3 Review Test",
            "manual_transcript": "I will kill him tonight.\nStop talking or I will beat you.",
        },
    )
    assert up.status_code == 201, up.text
    rec = up.json()
    flagged = [d for d in rec["detections"] if d["category_code"] != "ROUTINE"]
    assert len(flagged) >= 1
    det_id = flagged[0]["id"]

    # Confirm
    c_res = client.post(f"/api/v1/detections/{det_id}/review", headers=hdr, json={"action": "CONFIRM", "officer_remarks": "Verified"})
    assert c_res.status_code == 200
    assert c_res.json()["review_status"] == "CONFIRMED"

    # Correct category & priority
    corr_res = client.post(
        f"/api/v1/detections/{det_id}/review",
        headers=hdr,
        json={
            "action": "CORRECT",
            "corrected_category": "Intimidation",
            "corrected_priority": "HIGH",
            "officer_remarks": "Reclassified as intimidation",
        },
    )
    assert corr_res.status_code == 200
    assert corr_res.json()["review_status"] == "CORRECTED"
    assert corr_res.json()["category"] == "Intimidation"
    assert corr_res.json()["review_priority"] == "High"

    # Dismiss
    d_res = client.post(f"/api/v1/detections/{det_id}/review", headers=hdr, json={"action": "DISMISS", "officer_remarks": "False positive"})
    assert d_res.status_code == 200
    assert d_res.json()["review_status"] == "DISMISSED"

    # Standardized results list returns updated status
    listed = client.get(f"/api/v1/intelligence/results?conversation_id={rec['id']}", headers=hdr).json()
    assert any(x["review_status"] == "DISMISSED" for x in listed)
