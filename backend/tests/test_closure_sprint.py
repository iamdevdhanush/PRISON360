"""Regression tests for PRISON360 Final Defect Closure Sprint (P1–P8)."""

from __future__ import annotations

import io
import os
import struct
import tempfile
import wave
from pathlib import Path
from unittest.mock import MagicMock, patch

import av
import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("DATABASE_URL", "sqlite:///./data/test_prison360.db")
os.environ.setdefault("ASR_PROVIDER", "unavailable")

from app.api.router import _reset_login_rate_limits  # noqa: E402
from app.core.config import Settings, get_settings  # noqa: E402
from app.core.database import Base, SessionLocal, engine  # noqa: E402
from app.core.security import create_access_token, hash_password  # noqa: E402
from app.core.storage import LocalProtectedStorage, compute_sha256_bytes  # noqa: E402
from app.db_seed import seed_database  # noqa: E402
from app.models.entities import Role, User  # noqa: E402
from app.services.audio_utils import validate_audio_bytes  # noqa: E402
from app.services.sarvam_asr_adapter import SarvamASRAdapter  # noqa: E402
from app.services.search_utils import expand_search_terms  # noqa: E402


def _make_wav_bytes(duration_sec: float = 0.5, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        n = int(duration_sec * sample_rate)
        t = np.linspace(0, duration_sec, n, endpoint=False)
        samples = (np.sin(2 * np.pi * 440 * t) * 12000).astype(np.int16)
        wf.writeframes(samples.tobytes())
    return buf.getvalue()


def _encode_via_pyav(fmt: str, codec: str, sample_rate: int = 16000, duration_sec: float = 0.5) -> bytes:
    buf = io.BytesIO()
    with av.open(buf, mode="w", format=fmt) as out:
        stream = out.add_stream(codec, rate=sample_rate)
        stream.layout = "mono"
        n = int(duration_sec * sample_rate)
        t = np.linspace(0, duration_sec, n, endpoint=False)
        pcm = (np.sin(2 * np.pi * 440 * t) * 10000).astype(np.int16)
        frame = av.AudioFrame.from_ndarray(pcm.reshape(1, -1), format="s16", layout="mono")
        frame.sample_rate = sample_rate
        for packet in stream.encode(frame):
            out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
    return buf.getvalue()


def test_aes_gcm_encryption_tamper_legacy_and_key_rotation():
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as td:
        root = Path(td)
        key_v1 = "11" * 32
        key_v2 = "22" * 32
        raw = b"RIFF....WAVEfmt secret-evidence-audio-payload"
        expected_sha = compute_sha256_bytes(raw)

        # Save encrypted under key_v1
        st1 = LocalProtectedStorage(root, encryption_key=key_v1)
        skey, digest, size = st1.save_bytes(raw, "call.wav")
        assert digest == expected_sha
        assert size == len(raw)
        assert st1.is_encrypted(skey) is True
        on_disk = st1.get_path(skey).read_bytes()
        assert b"secret-evidence-audio-payload" not in on_disk
        assert st1.read_bytes(skey) == raw
        assert st1.verify_integrity(skey, expected_sha) is True

        # Rotate key_v1 -> key_v2 using legacy keyring
        st2 = LocalProtectedStorage(root, encryption_key=key_v2, legacy_keys=key_v1)
        assert st2.rotate_object(skey, expected_sha) is True
        # Decryption succeeds with ONLY key_v2 now
        st2_only = LocalProtectedStorage(root, encryption_key=key_v2)
        assert st2_only.read_bytes(skey) == raw
        assert st2_only.verify_integrity(skey, expected_sha) is True

        # Legacy plaintext file still reads cleanly
        legacy_path = root / "recordings" / "legacy.wav"
        legacy_path.parent.mkdir(parents=True, exist_ok=True)
        legacy_path.write_bytes(raw)
        assert st2_only.is_encrypted("recordings/legacy.wav") is False
        assert st2_only.read_bytes("recordings/legacy.wav") == raw

        # 1-byte ciphertext flip fails verification immediately
        enc_path = st2_only.get_path(skey)
        tampered = bytearray(enc_path.read_bytes())
        tampered[-1] ^= 0xFF
        enc_path.write_bytes(bytes(tampered))
        assert st2_only.verify_integrity(skey, expected_sha) is False


def test_production_config_guard_rejects_default_secrets(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("SECRET_KEY", "replace-with-strong-random-secret-key-before-deployment")
    monkeypatch.setenv("INTEGRATION_API_KEY", "dev-integration-key-change-me")
    get_settings.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="SECRET_KEY"):
            get_settings()
    finally:
        monkeypatch.setenv("APP_ENV", "development")
        get_settings.cache_clear()


def test_audio_container_validation_all_formats():
    wav_ok = _make_wav_bytes(0.5)
    ok, err, dur, sr, ch, _ = validate_audio_bytes(wav_ok, "good.wav")
    assert ok is True and dur > 0 and sr == 16000 and ch == 1

    # Invalid / fake / truncated / empty
    assert validate_audio_bytes(b"", "empty.wav")[0] is False
    assert validate_audio_bytes(b"not-a-real-wav-file" * 20, "fake.wav")[0] is False
    assert validate_audio_bytes(wav_ok[:40], "truncated.wav")[0] is False
    assert validate_audio_bytes(b"MZ\x90\x00" + b"\x00" * 100, "evil.wav")[0] is False

    # Valid FLAC & MP3 via PyAV (if codecs available in local ffmpeg/PyAV build)
    for fmt, codec, ext in [("flac", "flac", ".flac"), ("mp3", "libmp3lame", ".mp3"), ("ipod", "aac", ".m4a")]:
        try:
            encoded = _encode_via_pyav(fmt, codec)
        except Exception:
            continue
        valid, msg, d, _, _, _ = validate_audio_bytes(encoded, f"synth{ext}")
        assert valid is True, f"{ext} failed validation: {msg}"
        assert d > 0


def test_login_rate_limit_and_stream_integrity_and_cross_script_search(monkeypatch):
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as td:
        vault = Path(td) / "vault"
        vault.mkdir(parents=True, exist_ok=True)
        monkeypatch.setenv("LOCAL_STORAGE_PATH", str(vault))
        monkeypatch.setenv("EVIDENCE_ENCRYPTION_KEY", "aa" * 32)
        monkeypatch.setenv("ASR_PROVIDER", "unavailable")
        get_settings.cache_clear()
        _reset_login_rate_limits()

        Base.metadata.create_all(bind=engine)
        db = SessionLocal()
        seed_database(db)
        admin_role = db.query(Role).filter(Role.code == "ADMIN").first()
        email = "sprint-admin@example.org"
        u = db.query(User).filter(User.email == email).first()
        if not u:
            u = User(email=email, full_name="Sprint Admin", password_hash=hash_password("StrongPass#2026"), role_id=admin_role.id, is_active=True)
            db.add(u)
            db.commit()
            db.refresh(u)
        hdr = {"Authorization": f"Bearer {create_access_token(u.id, 'ADMIN')}"}
        db.close()

        from app.main import app
        c = TestClient(app)

        # 5 wrong attempts -> 6th returns 429 with Retry-After
        for _ in range(5):
            r = c.post("/api/v1/auth/login", json={"email": email, "password": "wrong-password-1"})
            assert r.status_code == 401
        r_rl = c.post("/api/v1/auth/login", json={"email": email, "password": "wrong-password-1"})
        assert r_rl.status_code == 429
        assert "Retry-After" in r_rl.headers
        _reset_login_rate_limits()

        # Fake WAV rejected BEFORE saving
        bad = c.post(
            "/api/v1/recordings/upload",
            headers=hdr,
            files={"file": ("fake.wav", b"garbage-bytes" * 40, "audio/wav")},
            data={"title": "Fake", "consent_status": "CONSENTED_DEMO"},
        )
        assert bad.status_code == 400

        # Valid WAV encrypted on disk + cross-script search works without altering text
        raw_wav = _make_wav_bytes(0.6)
        up = c.post(
            "/api/v1/recordings/upload",
            headers=hdr,
            files={"file": ("codemix.wav", raw_wav, "audio/wav")},
            data={
                "title": "Code-Mix Vault Test",
                "consent_status": "CONSENTED_DEMO",
                "run_asr": "false",
                "manual_transcript": "ನಮಸ್ಕಾರ, ನಾನು ನಾಳೆ jail ಗೋಡೆ ಹಾರಿ ತಪ್ಪಿಸಿಕೊಳ್ಳುತ್ತೇನೆ.",
            },
        )
        assert up.status_code == 201
        rec = up.json()
        rid = rec["id"]

        # Stream decrypts and matches original bytes
        aud = c.get(f"/api/v1/recordings/{rid}/audio", headers=hdr)
        assert aud.status_code == 200
        assert aud.content == raw_wav

        # Cross-script search finds Kannada 'ಜೈಲ್' even though stored text says 'jail'
        assert any(x["id"] == rid for x in c.get("/api/v1/recordings?search=ಜೈಲ್", headers=hdr).json())
        assert any(x["id"] == rid for x in c.get("/api/v1/recordings?search=wall", headers=hdr).json())
        segs = c.get("/api/v1/transcripts/search?q=ಜೈಲ್", headers=hdr).json()
        assert len(segs) >= 1 and "jail" in segs[0]["text"]  # original script preserved!

        # Tamper stored encrypted file -> /audio returns 409 Conflict!
        from app.models.entities import Recording
        db_t = SessionLocal()
        r_obj = db_t.query(Recording).filter(Recording.id == rid).first()
        skey = r_obj.storage_key
        db_t.close()
        enc_file = LocalProtectedStorage(vault, encryption_key="aa" * 32).get_path(skey)
        buf = bytearray(enc_file.read_bytes())
        buf[-1] ^= 0xAA
        enc_file.write_bytes(bytes(buf))
        assert c.get(f"/api/v1/recordings/{rid}/audio", headers=hdr).status_code == 409

        # Cleanup
        c.delete(f"/api/v1/recordings/{rid}", headers=hdr)
        get_settings.cache_clear()


def test_sarvam_retry_and_malformed_response_handling():
    adapter = SarvamASRAdapter(api_key="test-key-secret-value", model="saaras:v4", mode="codemix")
    with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as f:
        f.write(_make_wav_bytes(0.4))
        wav_path = Path(f.name)
    try:
        resp_503 = MagicMock(status_code=503, headers={}, text="transient outage")
        resp_ok = MagicMock(status_code=200, headers={})
        resp_ok.json.return_value = {"transcript": "hello world", "language_code": "en-IN", "words": []}
        with patch("app.services.sarvam_asr_adapter.httpx.Client") as mock_cli:
            mock_cli.return_value.__enter__.return_value.post.side_effect = [resp_503, resp_ok]
            res = adapter.transcribe_file(wav_path, "en")
            assert res.status == "COMPLETED"
            assert res.segments[0].text == "hello world"

        resp_bad_json = MagicMock(status_code=200, headers={})
        resp_bad_json.json.side_effect = ValueError("Expecting value")
        with patch("app.services.sarvam_asr_adapter.httpx.Client") as mock_cli:
            mock_cli.return_value.__enter__.return_value.post.return_value = resp_bad_json
            res_bad = adapter.transcribe_file(wav_path, "en")
            assert res_bad.status == "FAILED"
            assert "malformed JSON" in res_bad.note
    finally:
        wav_path.unlink(missing_ok=True)


def test_cross_script_expand_search_terms():
    terms = expand_search_terms("ಜೈಲ್")
    assert "ಜೈಲ್" in terms and "jail" in terms and "prison" in terms
    assert len(expand_search_terms("multi word exact query here")) == 1
