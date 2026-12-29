# PRISON360 — Phase 6 Security Audit & Remediation Report

**Audit date:** 2026-12-30 IST  
**Scope:** Defensive security testing on isolated test databases only. No secrets or tokens logged.

## 1. Remediated Findings (Fixed & Verified)

### SEC-01 — Broken Access Control on Core Operational Endpoints & WebSockets (`CRITICAL` — **FIXED**)
- **Root cause:** 18 endpoints across `router.py` and `prisoners_router.py` used bare `Depends(get_current_user)` instead of `require_permissions(...)`, and `/ws/alerts` + `/ws/live/{session_id}` skipped role permission checks. A `CONSTABLE` account (`visits:own`, `notifications:own`) could read all recordings, download prisoner audio, inspect all alerts/incidents, and view admin rules/settings.
- **Fix:**
  - Enforced explicit permissions on `router.py` (`/dashboard/overview`, `/intelligence/status`, `/recordings*`, `/transcripts/search`, `/detections`, `/intelligence/evaluate-text`, `/alerts`, `/incidents*`, `/live/sessions`, `/admin/roles|categories|rules|config-versions|sources|settings`).
  - Added `prisoners:view` to `GET /api/v1/prisons` in `prisoners_router.py`.
  - Added `_ws_user_has_permission()` in `router.py` enforcing `alerts:view` on `/ws/alerts` and `live:monitor` on `/ws/live/{session_id}` (`close code 4403`).
  - Added active-user verification on `/ws/notifications` in `visits_router.py`.
- **Verification:** `80/80` RBAC matrix checks passed (`FAILURES=0`) + added permanent regression test `backend/tests/test_rbac_security.py`.

### SEC-02 — Hardcoded Seeded Demo Passwords (`HIGH` — **FIXED**)
- **Root cause:** `backend/app/cli.py` (`seed-visit-demo`) embedded static passwords for `admin@karnataka.gov.in` and `CON-001`–`CON-010`.
- **Fix:** Removed hardcoded passwords from `cli.py`; now reads `SEED_SUPER_ADMIN_PASSWORD` / `SEED_CONSTABLE_PASSWORD` from env or generates strong random secrets via `secrets.token_urlsafe(18)`. Rotated all 11 existing seeded demo accounts in `backend/data/prison360.db` (never printed; `admin@prison360.gov.in` untouched).

### SEC-03 — SQLAlchemy Deprecation Warnings in Search Subqueries (`LOW` — **FIXED**)
- **Root cause:** `router.py:477,498` passed `.subquery()` objects into `.in_()`.
- **Fix:** Replaced with `select(...)` constructs; verified zero regression in `test_search_with_select_subquery_no_error`.

## 2. Passed Security Checks
| Check | Result | Evidence |
|---|---|---|
| Unauthenticated access to protected routes | PASS (`401`) | `/recordings`, `/dashboard/overview`, `/admin/users` → `401` |
| Expired JWT token rejection | PASS (`401`) | `EXPIRED_TOKEN GET /auth/me -> 401` |
| SQL Injection (`' OR 1=1 --`) | PASS | Parameterized ORM queries return `0` rows |
| Path traversal filename sanitization | PASS | `sanitize_filename('../../etc/passwd.wav') == 'passwd.wav'` + `_safe_resolve` |
| Executable upload rejection | PASS (`400`) | `.exe` rejected (`400`); empty file rejected (`400`) |
| SHA-256 1-byte tamper detection | PASS | `before=True`, `after_1byte_flip=False` |
| Secret exposure in Git / frontend bundles | PASS | `.env` not tracked; `BUNDLE_SECRET_HITS=0` |
| External integration default key | PASS (`401`) | Default placeholder key rejected in live config |
| Least-privilege (`ANNOTATOR`, `AUDITOR`) | PASS | `ANNOTATOR` blocked from recordings/alerts; `AUDITOR` blocked from uploads (`403`), allowed audit logs (`200`) |

## 3. Updated Status After Final Defect Closure Sprint (2026-12-30)
| ID | Severity | Status | Evidence |
|---|---|---|---|
| **SEC-04 (audio vault)** | HIGH | **FIXED** | AES-256-GCM envelope encryption (`P360ENC1`) + key rotation + legacy plaintext compat (`storage.py`, `test_aes_gcm_encryption_tamper_legacy_and_key_rotation`). Live `EVIDENCE_ENCRYPTION_KEY` stored in gitignored `backend/.env` (never printed). SQLite DB rows still rely on OS/disk encryption (BitLocker/LUKS). |
| **SEC-05 (login rate limit)** | MEDIUM | **FIXED** | Thread-safe sliding-window throttle (`5` fails / `5 min` → `HTTP 429` + `Retry-After`) + `LOGIN_RATE_LIMITED` audit event (`router.py`). |
| **SEC-06 (fake `.wav` upload)** | MEDIUM | **FIXED** | Real stdlib `wave` + PyAV container/stream validation (`validate_audio_bytes` in `audio_utils.py`) rejects invalid/truncated/fake files with `HTTP 400` before STT. |
| **SEC-07 (upload RAM buffering)** | MEDIUM | **FIXED** | 1 MB streaming chunked read enforcing `max_upload_size_mb` (`HTTP 413` verified). |
| **SEC-08 (insecure defaults)** | MEDIUM | **FIXED** | Production fail-fast guard in `config.py` rejects default/weak `SECRET_KEY` or `INTEGRATION_API_KEY` (`test_production_config_guard_rejects_default_secrets`). |
| **SEC-09 (auto integrity check)** | LOW | **FIXED** | `GET /recordings/{id}/audio` decrypts & verifies SHA-256 on every stream, logging `EVIDENCE_TAMPER_DETECTED` and returning `HTTP 409 Conflict` on mismatch. |
| **SEC-10 (cloud STT egress)** | INFO | **OPEN (Disclosed)** | Consented demo audio sent to `api.sarvam.ai`; air-gapped on-prem ASR required for real prison deployments. |

