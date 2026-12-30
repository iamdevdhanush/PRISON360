"""API integration, RBAC, audio validation, and strict non-interference tests for Code-Word Intelligence."""

from __future__ import annotations

import io
import math
import struct
import wave

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.security import create_access_token, hash_password
from app.db_seed import seed_database
from app.main import app
from app.models import annotations as _annotations_models  # noqa: F401
from app.models import codewords as _codewords_models  # noqa: F401
from app.models.entities import Alert, Detection, Incident, Recording, Role, User
from app.services.asr_adapter import ASRResult, ASRSegment
from app.services.contextual_classifier import get_contextual_classifier


def _valid_wav_bytes(duration_sec: float = 0.6, sr: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = [int(10000 * math.sin(2 * math.pi * 440 * i / sr)) for i in range(int(duration_sec * sr))]
        wf.writeframes(struct.pack("<" + "h" * len(frames), *frames))
    return buf.getvalue()


@pytest.fixture()
def cw_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(bind=engine, future=True)

    db = TestingSession()
    seed_database(db)
    admin_role = db.query(Role).filter(Role.code == "ADMIN").first()
    constable_role = db.query(Role).filter(Role.code == "CONSTABLE").first()

    admin = User(
        email="cw-admin@example.org",
        full_name="CW Admin",
        password_hash=hash_password("StrongTestPass!123"),
        role_id=admin_role.id,
        is_active=True,
    )
    constable = User(
        email="cw-constable@example.org",
        full_name="CW Constable",
        password_hash=hash_password("StrongTestPass!123"),
        role_id=constable_role.id,
        is_active=True,
    )
    db.add_all([admin, constable])
    db.commit()
    admin_token = create_access_token(admin.id, "ADMIN")
    constable_token = create_access_token(constable.id, "CONSTABLE")
    db.close()

    def _override_db():
        s = TestingSession()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = _override_db
    with TestClient(app) as c:
        yield c, TestingSession, {"Authorization": f"Bearer {admin_token}"}, {"Authorization": f"Bearer {constable_token}"}
    app.dependency_overrides.clear()
    engine.dispose()


def test_rbac_blocks_unauthorized_and_constable(cw_client):
    client, _, admin_hdr, const_hdr = cw_client
    assert client.get("/api/v1/codewords/overview").status_code == 401
    assert client.get("/api/v1/codewords/overview", headers=const_hdr).status_code == 403
    assert client.post(
        "/api/v1/codewords/analyze-text",
        json={"transcript_text": "hello world"},
        headers=const_hdr,
    ).status_code == 403
    assert client.post(
        "/api/v1/codewords/lexicon",
        json={"expression": "x", "contextual_definition": "test def"},
        headers=const_hdr,
    ).status_code == 403
    assert client.get("/api/v1/codewords/overview", headers=admin_hdr).status_code == 200


def test_lexicon_crud_analysis_review_and_strict_non_interference(cw_client):
    client, Session, admin_hdr, _ = cw_client

    # Empty & invalid language validation
    assert client.post("/api/v1/codewords/analyze-text", json={"transcript_text": "   "}, headers=admin_hdr).status_code == 422
    assert client.post(
        "/api/v1/codewords/analyze-text",
        json={"transcript_text": "hello", "language": "zz-invalid"},
        headers=admin_hdr,
    ).status_code == 422

    # Lexicon CRUD
    created = client.post(
        "/api/v1/codewords/lexicon",
        json={
            "expression": "blue umbrella",
            "language": "en",
            "alternative_spellings": ["blu umbrella"],
            "contextual_definition": "FICTIONAL_TEST_DATA: synthetic marker phrase.",
            "category": "TEST_SLANG",
            "provenance": "FICTIONAL_TEST_DATA",
            "confidence": 0.7,
        },
        headers=admin_hdr,
    )
    assert created.status_code == 201
    entry_id = created.json()["id"]

    listing = client.get("/api/v1/codewords/lexicon?search=blue", headers=admin_hdr)
    assert listing.status_code == 200 and len(listing.json()) == 1

    upd = client.put(
        f"/api/v1/codewords/lexicon/{entry_id}",
        json={"confidence": 0.8},
        headers=admin_hdr,
    )
    assert upd.status_code == 200 and upd.json()["confidence"] == 0.8

    # Text analysis (deliberately contains threat-like wording to PROVE zero alerts/incidents/detections created!)
    ana = client.post(
        "/api/v1/codewords/analyze-text",
        json={"transcript_text": "Tomorrow we will escape from jail with the blue umbrella."},
        headers=admin_hdr,
    )
    assert ana.status_code == 201
    body = ana.json()
    assert body["lexicon_match_status"] == "MATCHED"
    assert len(body["matches"]) == 1
    analysis_id = body["id"]

    # History & Review
    hist = client.get("/api/v1/codewords/history", headers=admin_hdr)
    assert hist.status_code == 200 and len(hist.json()) == 1

    detail = client.get(f"/api/v1/codewords/history/{analysis_id}", headers=admin_hdr)
    assert detail.status_code == 200

    rev = client.post(
        f"/api/v1/codewords/history/{analysis_id}/review",
        json={"decision": "CONFIRM", "comments": "Verified fictional test entry."},
        headers=admin_hdr,
    )
    assert rev.status_code == 200 and rev.json()["review_status"] == "Human Confirmed"

    # STRICT NON-INTERFERENCE CHECK: core tables must have ZERO rows created!
    db = Session()
    try:
        assert db.query(Recording).count() == 0
        assert db.query(Detection).count() == 0
        assert db.query(Alert).count() == 0
        assert db.query(Incident).count() == 0

        # Confirm existing contextual_classifier still behaves identically on its own
        cls_res = get_contextual_classifier().classify_segment(
            text="Tomorrow I will escape from jail.",
            language_code="en",
            db=db,
        )
        assert cls_res.category_code == "ESCAPE"
    finally:
        db.close()

    # Delete dictionary entry
    assert client.delete(f"/api/v1/codewords/lexicon/{entry_id}", headers=admin_hdr).status_code == 204
    assert client.get("/api/v1/codewords/lexicon", headers=admin_hdr).json() == []


def test_audio_analysis_rejects_fake_and_reuses_asr_without_side_effects(cw_client, monkeypatch):
    client, Session, admin_hdr, _ = cw_client

    # Reject fake WAV
    bad = client.post(
        "/api/v1/codewords/analyze-audio",
        files={"file": ("fake.wav", b"not a real wav file at all", "audio/wav")},
        headers=admin_hdr,
    )
    assert bad.status_code == 400

    # Create fictional entry
    client.post(
        "/api/v1/codewords/lexicon",
        json={
            "expression": "copper coin",
            "language": "en",
            "contextual_definition": "FICTIONAL_TEST_DATA: unit test phrase.",
            "category": "TEST_SLANG",
            "provenance": "FICTIONAL_TEST_DATA",
        },
        headers=admin_hdr,
    )

    class _MockASR:
        def transcribe_file(self, _path, language=None):
            return ASRResult(
                status="COMPLETED",
                engine="mock-sarvam-saaras-v4",
                note="mocked transcript for unit test",
                segments=[ASRSegment(start_time_sec=0.0, end_time_sec=0.6, text="Pass the copper coin near the gate.")],
            )

    import app.api.codeword_router as cw_mod

    monkeypatch.setattr(cw_mod, "get_asr_adapter", lambda: _MockASR())

    ok = client.post(
        "/api/v1/codewords/analyze-audio",
        files={"file": ("sample.wav", _valid_wav_bytes(), "audio/wav")},
        data={"language": "en"},
        headers=admin_hdr,
    )
    assert ok.status_code == 201
    res = ok.json()
    assert res["analysis_source"] == "AUDIO"
    assert res["asr_engine"] == "mock-sarvam-saaras-v4"
    assert len(res["matches"]) == 1

    # Verify zero side effects on core tables
    db = Session()
    try:
        assert db.query(Recording).count() == 0
        assert db.query(Detection).count() == 0
        assert db.query(Alert).count() == 0
        assert db.query(Incident).count() == 0
    finally:
        db.close()
