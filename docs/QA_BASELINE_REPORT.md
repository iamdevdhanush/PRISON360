# PRISON360 — Phase 0 QA Baseline Report

**Project root:** `D:\PRISON360`  
**Audit date:** 2026-12-30 IST  
**Scope:** Full-stack discovery of actual implementation (not README claims).

## 1. Environment & Infrastructure
- **OS:** Windows (PowerShell 5.1)
- **Disk free space:** `D:\` 53.8 GB free / 170.8 GB used; `C:\` 56.7 GB free / 193.2 GB used
- **Git HEAD:** `16e2421` (`feat: add backend and frontend services for live 2-phone visit calls and AI analysis`)
- **Pre-audit uncommitted modifications:** `backend/app/api/prisoners_router.py`, `backend/app/api/router.py`, `backend/app/api/visits_router.py`, `backend/app/cli.py` (RBAC lockdown & password rotation)
- **Running services:**
  - Frontend: Next.js 15.1.3 production server (`next start -p 3000`, PID `3008`) — ready in `813ms`
  - Backend: FastAPI / Uvicorn without `--reload` (`127.0.0.1:8000`, PID `10304`)
  - Local reverse proxy: `scripts/dev_proxy.mjs` (`127.0.0.1:3001`, PID `17508`)
  - Public tunnel: Previous Pinggy free tunnel expired at `1h1m41s`; Cloudflare Quick Tunnel `trycloudflare.com` currently returns `Error 1016 / NXDOMAIN` on Cloudflare's authoritative zone (`kevin.ns.cloudflare.com`, SOA `2424050967`).

## 2. Architecture Inventory
- **Frontend:** Next.js 15.1.3, React 19, TypeScript 5.7, Tailwind CSS 3.4, `lucide-react`, `recharts`. **22 routes** under `frontend/src/app/`:
  - Core: `/`, `/login`, `/live`, `/recordings`, `/alerts`, `/incidents`, `/reports`, `/reports/handover`, `/admin`, `/prisoners`, `/prisoners/[id]`
  - Visits & Calls: `/visits`, `/visits/allot`, `/visits/records`, `/visits/call/[assignmentId]`, `/call/[assignmentId]` (public zero-login booth phone), `/constable`
  - Redirects / Hidden ML Views: `/evidence`, `/audit-logs`, `/annotations`, `/intelligence`, `/transcripts`
- **Backend:** FastAPI, SQLAlchemy 2.0, Alembic, Pydantic v2, PyJWT, bcrypt, `httpx`, `websockets`, `PyAV 17.1.0`, `numpy`, `scipy`.
  - **OpenAPI REST surface:** **87 paths / 105 operations** + **4 WebSocket routes** (`/api/v1/ws/alerts`, `/api/v1/ws/live/{session_id}`, `/api/v1/ws/notifications`, `/api/v1/ws/call/{assignment_id}`)
  - Routers: `router.py`, `prisoners_router.py`, `visits_router.py`, `call_router.py`, `annotations_router.py`, `integration_router.py`
- **Database:** Active DB is **SQLite** (`backend/data/prison360.db`, WAL mode). PostgreSQL normalized & code-ready via `DATABASE_URL`.
  - Schema check: `ORM_ONLY_TABLES: []`, `DB_ONLY_TABLES: []`, `SCHEMA_DIFFS: []`
  - `PRAGMA integrity_check`: `ok` | `PRAGMA foreign_key_check`: `0` violations
- **AI / ML Pipeline:**
  - Primary STT: **Sarvam AI REST API** (`https://api.sarvam.ai/speech-to-text`, model `saaras:v4`, `mode=codemix`, native script only, no auto-translation)
  - Local fallback STT: `faster-whisper (small, int8)` via `HybridASRAdapter`
  - Diarization: Lightweight anonymous turn heuristic (`speaker_uncertainty=True` always — not neural diarization)
  - Contextual Classifier: `ContextualRulesClassifier` (`contextual-rules-v1`, DB-versioned rules + `CODE_MIX_COOCCURRENCE_RULES` + optional DravidianCodeMix v2 offensive-language ML fallback for Kannada/code-mix only)
  - ML Workspace (`ml/`): 10/10 unit tests passing (`ml/tests/test_contextual_dataset.py`, `test_ml_platform.py`)
- **Storage:** `LocalProtectedStorage` (`backend/data/evidence_vault`), SHA-256 tamper verification, path-traversal blocking, outside static web root. **Plaintext on disk** (no AES/Fernet app-level encryption at rest).

## 3. Feature Implementation Status
| Area | Status | Notes |
|---|---|---|
| Recorded Audio Upload, Playback, Search | WORKING | Fake `.wav` magic bytes not rejected on upload |
| Server-Side AI STT (`Sarvam saaras:v4 codemix`) | WORKING | Real Kannada/Hindi/English/code-mix verified |
| Contextual Detection & False-Positive Suppression | PARTIALLY WORKING | Subtle negation (`"will not escape"`) false-positives; unlisted slang missed |
| Alert & Incident Review Workflow | WORKING | Human-in-the-loop enforced |
| Visit & Constable Allotment + Auto-Allot | WORKING | Atomic locking, shift checks, idempotency verified |
| Zero-Login 2-Phone WebRTC Live Call | PARTIALLY WORKING | Works over HTTPS/WSS on same Wi-Fi; no TURN server for cross-carrier 4G/5G; no auto-seal to vault |
| Constable Mobile Portal + 1-Tap SOS | WORKING | No offline queue |
| Cross-Visit Patterns + Shift Handover PDF | WORKING | Live DB-backed |
| RBAC & WebSocket Authorization | WORKING | Hardened during audit (`80/80` matrix checks passed) |
| Encryption at Rest (Audio + DB) | NOT IMPLEMENTED | Plaintext bytes on disk |
| Login Rate Limiting (`429`) | NOT IMPLEMENTED | Confirmed missing |
| Labeled Prison Benchmark Evaluation | BLOCKED | `PENDING_LABELLED_DATASET` (no fabricated metrics) |
| Automated Interactive Browser QA | BLOCKED / NOT VERIFIED | Chrome remote debugging port unavailable on host |

