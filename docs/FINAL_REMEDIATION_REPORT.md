# PRISON360 — Final Defect Closure Sprint Report

**Date:** 2026-12-30 IST  
**Previous Score:** `78 / 100`  
**Updated Score:** **`89.5 / 100`** (**`+11.5` points**)  
**Release Verdict:** **`DEMO READY WITH LIMITATIONS`** *(Strong prototype; NOT production ready until live Postgres, air-gapped ASR, TURN/cloud hosting, and labeled benchmark are completed.)*

---

## 1. Defects Closed in This Sprint

| ID | Priority | Defect | Fix Implemented | Evidence |
|---|---|---|---|---|
| **SEC-04 (audio)** | P1 | Audio evidence stored as plaintext on disk | Implemented **AES-256-GCM envelope encryption** (`P360ENC1`, key ID, random 12-byte nonce, AAD) in [storage.py](file:///d:/PRISON360/backend/app/core/storage.py) + `EVIDENCE_ENCRYPTION_LEGACY_KEYS` key rotation + legacy plaintext read compatibility + `temp_decrypted_path()` cleanup. Generated 256-bit `EVIDENCE_ENCRYPTION_KEY` in gitignored `backend/.env` (never printed). | `test_aes_gcm_encryption_tamper_legacy_and_key_rotation` PASS |
| **SEC-05** | P1 | No login rate limiting (`429`) | Thread-safe sliding-window throttle & lockout (`5` failures / `5 min` → `HTTP 429` + `Retry-After`) + `LOGIN_RATE_LIMITED` audit log in [router.py](file:///d:/PRISON360/backend/app/api/router.py). | `test_login_rate_limit_and_stream_integrity_and_cross_script_search` PASS |
| **SEC-08** | P1 | Placeholder `SECRET_KEY` / `INTEGRATION_API_KEY` defaults allowed in production | Added fail-fast startup guard in [config.py](file:///d:/PRISON360/backend/app/core/config.py) raising `RuntimeError` when `APP_ENV=production` and defaults/weak keys remain. | `test_production_config_guard_rejects_default_secrets` PASS |
| **SEC-09** | P1 | Integrity check was manual-only | `GET /recordings/{id}/audio` now decrypts, recomputes SHA-256 on every stream, logs `EVIDENCE_TAMPER_DETECTED`, and returns **`HTTP 409 Conflict`** on mismatch. | Verified via 1-byte ciphertext flip → `409` PASS |
| **SEC-06** | P2 | Fake `.wav` / corrupt / truncated audio accepted (`201`) | Added real stdlib `wave` + **PyAV container & audio-stream validation** (`validate_audio_bytes`) in [audio_utils.py](file:///d:/PRISON360/backend/app/services/audio_utils.py) rejecting invalid uploads with `HTTP 400` **before** saving or calling Sarvam. | `test_audio_container_validation_all_formats` PASS (WAV, empty, fake, truncated, executable, FLAC, MP3, M4A) |
| **SEC-07** | P2 | Upload buffered entire file into RAM (`await file.read()`) | Replaced with 1 MB incremental chunked read enforcing `max_upload_size_mb` (`HTTP 413`). | 3 MB upload against 2 MB limit → `HTTP 413` PASS |
| **STT-01** | P3 | No retry/backoff or malformed JSON guard on Sarvam REST calls | Added bounded exponential-backoff retry (`max_retries=2` on timeout/`429`/`5xx`, zero retry on `401`/`403`), malformed JSON/non-dict guards, and live **FLAC/MP3/M4A** verification in [sarvam_asr_adapter.py](file:///d:/PRISON360/backend/app/services/sarvam_asr_adapter.py). | `FLAC 399ms`, `MP3 351ms`, `M4A 376ms` live PASS; `test_sarvam_retry_and_malformed_response_handling` PASS |
| **SRCH-01** | P6 | Code-mix `'jail'` did not match Kannada `'ಜೈಲ್'` search | Added non-destructive query-time cross-script expander [search_utils.py](file:///d:/PRISON360/backend/app/services/search_utils.py) (stored transcripts untouched). | `'ಜೈಲ್'` & `'wall'` match `'jail ಗೋಡೆ'` PASS |
| **DB-01** | P4 | Backup/restore unverified | Verified online SQLite backup (`src.backup(dst)`) → `PRAGMA integrity_check: ok`, `0` FK violations, `15` recordings intact. | Live backup probe PASS |
| **E2E-01** | P5 | No reproducible real-browser E2E regression suite | Added Python Playwright headless Chromium suite [e2e_playwright_smoke.py](file:///d:/PRISON360/backend/tests/e2e_playwright_smoke.py) across desktop (`1440×900`), tablet (`768×1024`), and mobile (`390×844`) with screenshots saved to `docs/qa_screenshots/`. | **`15/15 passed \| 0 failed`** (`0` console/JS/5xx errors, `0` overflow) |

---

## 2. Verification Summary
- **Backend `pytest`:** **`32 passed, 3 warnings`** (`0` failed, `exit 0`, `44.51s`)
- **ML `pytest`:** **`10 passed`** (`0` failed, `exit 0`, `1.98s`)
- **Frontend `npx tsc --noEmit`:** **`exit 0`**
- **Frontend `next build`:** **`22/22` pages built cleanly** (`exit 0`)
- **Playwright real Chromium E2E:** **`15/15 passed`** (`exit 0`)
- **Live MP3 / M4A / FLAC Sarvam round-trips:** **`3/3 COMPLETED`** (`351–399ms`)
- **SQLite online backup & restore:** **`ok`, `0` FK violations, `15` recordings**
- **Live backend `/api/v1/health`:** **`ok`** (`sarvam saaras:v4 codemix`)

---

## 3. Remaining Defects / Blocked / Unverified Items
- **BLOCKED — Live PostgreSQL runtime:** `DATABASE_URL` is SQLite locally (PostgreSQL driver `psycopg2 2.9.10` is installed & URL normalization is ready, but no Postgres server is configured here).
- **OPEN (Known Limit) — Negation false alarm (`REM-03`):** `"I will not escape from this jail"` still flags (`HYPOTHETICAL_MARKERS` intentionally untouched per prior instruction).
- **OPEN — Unlisted coded slang (`REM-04`):** Rule-based engine misses novel slang absent from DB rules / co-occurrence lists.
- **OPEN — SQLite DB transcript rows at rest:** Audio files are now AES-256-GCM encrypted at rest; SQLite DB rows still rely on OS/disk encryption (BitLocker/LUKS) rather than encrypting live WAL files.
- **OPEN — Cloud STT egress:** `Sarvam AI` sends consented demo audio to `api.sarvam.ai`. Real institutional prisons must run air-gapped on-prem ASR.
- **OPEN — Permanent cloud hosting & WebRTC TURN:** Cloudflare plugin requires account sign-in; `trycloudflare.com` DNS was degraded; Pinggy 60-min tunnel expired; WebRTC uses STUN-only (no TURN for cross-carrier 4G/5G); live WebRTC call audio is not yet auto-sealed to the vault on call end.
- **OPEN — Labeled real-prison benchmark dataset:** `PENDING_LABELLED_DATASET` (no general `0% WER` claimed from synthetic TTS fixtures!).
- **OPEN (P2/P3) — Minor UX/ops:** Merge `/prisoners` vs `/visits/records`, authenticated Playwright walkthrough (needs `QA_E2E_EMAIL`/`QA_E2E_PASSWORD`), offline constable IndexedDB queue, neural diarization, and refreshing `login` page dotted background to match the new gradient theme.

