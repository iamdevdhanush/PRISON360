"""Protected evidence storage abstraction with optional AES-256-GCM encryption at rest.

Envelope format (version 1):
    b"P360ENC1" (8B) | key_id_len (1B) | key_id (utf-8) | nonce (12B) | AES-256-GCM ciphertext+tag

Backward compatibility:
- Files written before encryption was enabled (no P360ENC1 header) still read and verify cleanly.
- Key rotation is supported via EVIDENCE_ENCRYPTION_LEGACY_KEYS (comma-separated) + rotate_object().
- Sensitive audio recordings are NEVER served from a public static directory.
"""

from __future__ import annotations

import base64
import hashlib
import os
import re
import tempfile
import uuid
from abc import ABC, abstractmethod
from contextlib import contextmanager
from pathlib import Path
from typing import Dict, Iterator, Optional, Tuple

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import get_settings

ALLOWED_AUDIO_EXTENSIONS = {".wav", ".mp3", ".m4a", ".ogg", ".webm", ".flac"}
ENC_MAGIC = b"P360ENC1"
NONCE_SIZE = 12


def sanitize_filename(filename: str) -> str:
    base = Path(filename).name
    cleaned = re.sub(r"[^a-zA-Z0-9._-]", "_", base)
    return cleaned[:120] if cleaned else "audio_upload.wav"


def compute_sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _derive_key_and_id(raw_secret: str) -> Tuple[str, bytes]:
    """Derive a 256-bit AES key and stable 8-char key ID without logging the secret."""
    s = raw_secret.strip()
    key_bytes: Optional[bytes] = None
    if len(s) == 64:
        try:
            cand = bytes.fromhex(s)
            if len(cand) == 32:
                key_bytes = cand
        except ValueError:
            pass
    if key_bytes is None:
        try:
            padded = s + "=" * (-len(s) % 4)
            cand = base64.urlsafe_b64decode(padded.encode("ascii"))
            if len(cand) == 32:
                key_bytes = cand
        except Exception:
            pass
    if key_bytes is None:
        key_bytes = hashlib.sha256(s.encode("utf-8")).digest()
    key_id = hashlib.sha256(b"p360-kid:" + key_bytes).hexdigest()[:8]
    return key_id, key_bytes


def _encrypt_envelope(plaintext: bytes, key_id: str, key_bytes: bytes) -> bytes:
    nonce = os.urandom(NONCE_SIZE)
    kid_bytes = key_id.encode("utf-8")
    aad = ENC_MAGIC + bytes([len(kid_bytes)]) + kid_bytes
    ciphertext = AESGCM(key_bytes).encrypt(nonce, plaintext, aad)
    return aad + nonce + ciphertext


def _decrypt_envelope(blob: bytes, keyring: Dict[str, bytes]) -> bytes:
    if not blob.startswith(ENC_MAGIC):
        return blob  # Legacy plaintext file (pre-encryption migration compatibility)
    if len(blob) < len(ENC_MAGIC) + 1 + NONCE_SIZE + 16:
        raise ValueError("Corrupted encrypted evidence envelope (truncated header).")
    kid_len = blob[len(ENC_MAGIC)]
    kid_end = len(ENC_MAGIC) + 1 + kid_len
    nonce_end = kid_end + NONCE_SIZE
    if len(blob) < nonce_end + 16:
        raise ValueError("Corrupted encrypted evidence envelope (invalid length).")
    key_id = blob[len(ENC_MAGIC) + 1 : kid_end].decode("utf-8", errors="strict")
    if key_id not in keyring:
        raise ValueError(f"Missing decryption key for key_id={key_id}.")
    aad = blob[:kid_end]
    nonce = blob[kid_end:nonce_end]
    ciphertext = blob[nonce_end:]
    return AESGCM(keyring[key_id]).decrypt(nonce, ciphertext, aad)


class StorageBackend(ABC):
    """Abstract storage interface allowing swap to S3/MinIO/GCS in production."""

    @abstractmethod
    def save_bytes(self, data: bytes, original_filename: str, prefix: str = "recordings") -> Tuple[str, str, int]:
        """Save bytes (encrypted when key configured) and return (storage_key, plaintext_sha256_hex, plaintext_size)."""

    @abstractmethod
    def read_bytes(self, storage_key: str) -> bytes:
        """Read and decrypt evidence bytes."""

    @abstractmethod
    def is_encrypted(self, storage_key: str) -> bool:
        """Return True if stored object uses AES-256-GCM envelope encryption."""

    @abstractmethod
    def rotate_object(self, storage_key: str, expected_sha256: str) -> bool:
        """Re-encrypt an object under the active encryption key and verify plaintext SHA-256."""

    @abstractmethod
    def get_path(self, storage_key: str) -> Path:
        """Resolve raw on-disk path (encrypted ciphertext when encryption is enabled)."""

    @abstractmethod
    def exists(self, storage_key: str) -> bool:
        """Check whether the object exists in protected storage."""

    @abstractmethod
    def verify_integrity(self, storage_key: str, expected_sha256: str) -> bool:
        """Decrypt (if encrypted), recompute plaintext SHA-256, and compare."""

    @abstractmethod
    def delete(self, storage_key: str) -> None:
        """Delete an object from storage."""


class LocalProtectedStorage(StorageBackend):
    """Local protected filesystem vault outside web roots with AES-256-GCM encryption at rest."""

    def __init__(
        self,
        root: Path,
        encryption_key: Optional[str] = None,
        legacy_keys: Optional[str] = None,
    ):
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self._active_key_id: Optional[str] = None
        self._active_key: Optional[bytes] = None
        self._keyring: Dict[str, bytes] = {}
        if encryption_key and encryption_key.strip():
            kid, kbytes = _derive_key_and_id(encryption_key)
            self._active_key_id = kid
            self._active_key = kbytes
            self._keyring[kid] = kbytes
        if legacy_keys:
            for item in legacy_keys.split(","):
                if item.strip():
                    lkid, lkbytes = _derive_key_and_id(item)
                    self._keyring[lkid] = lkbytes

    @property
    def encryption_enabled(self) -> bool:
        return self._active_key is not None and self._active_key_id is not None

    def _safe_resolve(self, storage_key: str) -> Path:
        candidate = (self.root / storage_key).resolve()
        if not str(candidate).startswith(str(self.root)):
            raise ValueError("Invalid storage key: path traversal blocked")
        return candidate

    def save_bytes(self, data: bytes, original_filename: str, prefix: str = "recordings") -> Tuple[str, str, int]:
        safe_name = sanitize_filename(original_filename)
        ext = Path(safe_name).suffix.lower() or ".wav"
        unique_name = f"{uuid.uuid4().hex}{ext}"
        storage_key = f"{prefix}/{unique_name}"
        target = self._safe_resolve(storage_key)
        target.parent.mkdir(parents=True, exist_ok=True)

        digest = compute_sha256_bytes(data)
        payload = (
            _encrypt_envelope(data, self._active_key_id, self._active_key)
            if self.encryption_enabled
            else data
        )
        tmp_target = target.with_suffix(target.suffix + ".tmp")
        tmp_target.write_bytes(payload)
        os.replace(tmp_target, target)
        return storage_key, digest, len(data)

    def read_bytes(self, storage_key: str) -> bytes:
        path = self._safe_resolve(storage_key)
        if not path.is_file():
            raise FileNotFoundError("Protected audio file missing from storage vault.")
        blob = path.read_bytes()
        return _decrypt_envelope(blob, self._keyring)

    def is_encrypted(self, storage_key: str) -> bool:
        path = self._safe_resolve(storage_key)
        if not path.is_file():
            return False
        with path.open("rb") as f:
            return f.read(len(ENC_MAGIC)) == ENC_MAGIC

    def rotate_object(self, storage_key: str, expected_sha256: str) -> bool:
        if not self.encryption_enabled:
            raise RuntimeError("Cannot rotate encryption key without active EVIDENCE_ENCRYPTION_KEY.")
        path = self._safe_resolve(storage_key)
        if not path.is_file():
            return False
        plaintext = self.read_bytes(storage_key)
        if compute_sha256_bytes(plaintext).lower() != expected_sha256.lower():
            return False
        new_blob = _encrypt_envelope(plaintext, self._active_key_id, self._active_key)
        tmp_target = path.with_suffix(path.suffix + ".rot.tmp")
        tmp_target.write_bytes(new_blob)
        os.replace(tmp_target, path)
        return self.verify_integrity(storage_key, expected_sha256)

    @contextmanager
    def temp_decrypted_path(self, storage_key: str) -> Iterator[Path]:
        """Yield a temporary decrypted file path for PyAV/ASR and always unlink on exit."""
        raw_path = self._safe_resolve(storage_key)
        if not raw_path.is_file():
            raise FileNotFoundError("Protected audio file missing from storage vault.")
        if not self.is_encrypted(storage_key):
            yield raw_path
            return
        plaintext = self.read_bytes(storage_key)
        suffix = raw_path.suffix or ".wav"
        tmp = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
        tmp_path = Path(tmp.name)
        try:
            tmp.write(plaintext)
            tmp.close()
            yield tmp_path
        finally:
            try:
                if tmp_path.exists():
                    tmp_path.unlink()
            except Exception:
                pass

    def get_path(self, storage_key: str) -> Path:
        return self._safe_resolve(storage_key)

    def exists(self, storage_key: str) -> bool:
        try:
            return self._safe_resolve(storage_key).is_file()
        except ValueError:
            return False

    def verify_integrity(self, storage_key: str, expected_sha256: str) -> bool:
        try:
            plaintext = self.read_bytes(storage_key)
        except Exception:
            return False
        return compute_sha256_bytes(plaintext).lower() == expected_sha256.lower()

    def delete(self, storage_key: str) -> None:
        path = self._safe_resolve(storage_key)
        if path.is_file():
            path.unlink()


def get_storage_backend() -> StorageBackend:
    settings = get_settings()
    return LocalProtectedStorage(
        settings.storage_dir,
        encryption_key=settings.evidence_encryption_key,
        legacy_keys=settings.evidence_encryption_legacy_keys,
    )
