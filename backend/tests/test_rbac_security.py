"""Regression tests for RBAC lockdown, WebSocket auth, tamper detection, and power features."""

from __future__ import annotations

import io
import os
import tempfile
import wave
from datetime import datetime, timedelta, timezone
from pathlib import Path


def _valid_wav_bytes(duration_sec: float = 0.25, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b"\x00\x00" * int(duration_sec * sample_rate))
    return buf.getvalue()

import jwt
import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("DATABASE_URL", "sqlite:///./data/test_prison360.db")
os.environ.setdefault("ASR_PROVIDER", "unavailable")

from app.core.config import get_settings  # noqa: E402
from app.core.database import Base, SessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.core.storage import LocalProtectedStorage, sanitize_filename
from app.db_seed import seed_database
from app.models.entities import Role, User


@pytest.fixture()
def qa_client(monkeypatch):
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        vault = Path(tmp) / "vault"
        vault.mkdir(parents=True, exist_ok=True)
        monkeypatch.setenv("LOCAL_STORAGE_PATH", str(vault))
        monkeypatch.setenv("ASR_PROVIDER", "unavailable")
        get_settings.cache_clear()

        from app.services.asr_adapter import reset_asr_adapter_cache
        reset_asr_adapter_cache()

        Base.metadata.create_all(bind=engine)
        db = SessionLocal()
        seed_database(db)

        tokens = {}
        headers = {}
        for code in ("ADMIN", "OFFICER", "CONSTABLE", "ANNOTATOR", "AUDITOR"):
            role = db.query(Role).filter(Role.code == code).first()
            email = f"qa-{code.lower()}@rbac.test"
            u = db.query(User).filter(User.email == email).first()
            if not u:
                u = User(
                    email=email,
                    full_name=f"QA {code}",
                    password_hash=hash_password("QaSecure#2026"),
                    role_id=role.id,
                    is_active=True,
                )
                db.add(u)
                db.commit()
                db.refresh(u)
            tok = create_access_token(u.id, code)
            tokens[code] = tok
            headers[code] = {"Authorization": f"Bearer {tok}"}

        from app.main import app
        client = TestClient(app)
        yield client, headers, tokens, vault
        db.close()


def test_rbac_blocks_constable_and_allows_authorized_roles(qa_client):
    c, h, tokens, _ = qa_client
    rec = c.post(
        "/api/v1/recordings/upload",
        headers=h["ADMIN"],
        files={"file": ("qa.wav", _valid_wav_bytes(), "audio/wav")},
        data={"title": "RBAC Recording", "consent_status": "CONSENTED_DEMO", "run_asr": "false"},
    )
    assert rec.status_code == 201
    rid = rec.json()["id"]

    # CONSTABLE refused on every sensitive endpoint
    for path in [
        "/api/v1/dashboard/overview",
        "/api/v1/intelligence/status",
        "/api/v1/recordings",
        f"/api/v1/recordings/{rid}",
        f"/api/v1/recordings/{rid}/audio",
        "/api/v1/transcripts/search",
        "/api/v1/detections",
        "/api/v1/alerts",
        "/api/v1/incidents",
        "/api/v1/live/sessions",
        "/api/v1/prisons",
        "/api/v1/admin/roles",
        "/api/v1/admin/categories",
        "/api/v1/admin/rules",
        "/api/v1/admin/config-versions",
        "/api/v1/admin/sources",
        "/api/v1/admin/settings",
        "/api/v1/admin/users",
    ]:
        assert c.get(path, headers=h["CONSTABLE"]).status_code == 403, f"CONSTABLE leaked {path}"

    # OFFICER allowed on operational routes, refused on admin routes
    assert c.get("/api/v1/recordings", headers=h["OFFICER"]).status_code == 200
    assert c.get("/api/v1/alerts", headers=h["OFFICER"]).status_code == 200
    assert c.get("/api/v1/admin/rules", headers=h["OFFICER"]).status_code == 403
    assert c.get("/api/v1/admin/settings", headers=h["OFFICER"]).status_code == 403

    # ANNOTATOR & AUDITOR least-privilege
    assert c.get("/api/v1/recordings", headers=h["ANNOTATOR"]).status_code == 403
    assert c.get("/api/v1/alerts", headers=h["ANNOTATOR"]).status_code == 403
    assert c.post(
        "/api/v1/recordings/upload",
        headers=h["AUDITOR"],
        files={"file": ("a.wav", _valid_wav_bytes(), "audio/wav")},
        data={"title": "blocked"},
    ).status_code == 403
    assert c.get("/api/v1/admin/audit-logs", headers=h["AUDITOR"]).status_code == 200

    # CONSTABLE portal & WebSockets
    assert c.get("/api/v1/constable/assignments", headers=h["CONSTABLE"]).status_code == 200
    assert c.get("/api/v1/notifications", headers=h["CONSTABLE"]).status_code == 200

    with pytest.raises(Exception):
        with c.websocket_connect(f"/api/v1/ws/alerts?token={tokens['CONSTABLE']}"):
            pass

    with c.websocket_connect(f"/api/v1/ws/alerts?token={tokens['OFFICER']}") as ws:
        ws.send_text("ping")


def test_expired_token_sqli_and_tamper_detection(qa_client):
    c, h, _, vault = qa_client
    settings = get_settings()
    exp_tok = jwt.encode(
        {"sub": "fake", "role": "ADMIN", "exp": int((datetime.now(timezone.utc) - timedelta(minutes=5)).timestamp())},
        settings.secret_key,
        algorithm=settings.jwt_algorithm,
    )
    assert c.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {exp_tok}"}).status_code == 401

    sqli = "' OR 1=1 --"
    assert c.get(f"/api/v1/recordings?search={sqli}", headers=h["ADMIN"]).json() == []
    assert c.get(f"/api/v1/transcripts/search?q={sqli}", headers=h["ADMIN"]).json() == []

    st = LocalProtectedStorage(vault)
    key, digest, _ = st.save_bytes(b"RIFF....WAVEfmt synthetic-data", "sample.wav")
    assert st.verify_integrity(key, digest) is True
    p = st.get_path(key)
    raw = bytearray(p.read_bytes())
    raw[-1] ^= 0xFF
    p.write_bytes(bytes(raw))
    assert st.verify_integrity(key, digest) is False
    assert sanitize_filename("../../etc/passwd.wav") == "passwd.wav"


def test_search_with_select_subquery_no_error(qa_client):
    c, h, _, _ = qa_client
    up = c.post(
        "/api/v1/recordings/upload",
        headers=h["ADMIN"],
        files={"file": ("search.wav", _valid_wav_bytes(), "audio/wav")},
        data={
            "title": "Search Regression",
            "consent_status": "CONSENTED_DEMO",
            "run_asr": "false",
            "manual_transcript": "I will jump the jail wall tonight",
        },
    )
    assert up.status_code == 201
    assert len(c.get("/api/v1/recordings?search=jail", headers=h["ADMIN"]).json()) >= 1
    assert len(c.get("/api/v1/recordings?flagged_only=true", headers=h["ADMIN"]).json()) >= 1
