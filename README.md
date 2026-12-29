# PRISON360 — Karnataka Prison Administration, Visit Allotment & Operations Platform

> **Security | Reform | Rehabilitation**  
> Government of Karnataka — Home Department (Prisons)

PRISON360 is an operational prison management platform featuring the **Prison Visit & Constable Allotment** module with role-based access (`SUPER_ADMIN` and `CONSTABLE`), PostgreSQL / SQLite support via SQLAlchemy + Alembic, real-time WebSocket & PWA notifications, and an external integration API.

---

## Architecture Overview

```
A:\PRISON360\
├── .env.example                 # Environment template (DATABASE_URL, INTEGRATION_API_KEY, etc.)
├── docker-compose.yml           # PostgreSQL + FastAPI + Next.js deployment stack
├── backend/                     # FastAPI + SQLAlchemy 2.0 + Alembic + WebSockets
│   ├── alembic/                 # Database migrations (PostgreSQL & SQLite compatible)
│   ├── app/
│   │   ├── api/                 # REST, WebSocket & /api/integration routers
│   │   ├── core/                # Config, DB engine, JWT + bcrypt RBAC security
│   │   ├── models/              # Normalized SQLAlchemy ORM models
│   │   ├── repositories/        # Dialect-agnostic data access layer
│   │   ├── schemas/             # Pydantic v2 contracts
│   │   ├── services/            # Availability, locking, lifecycle & notification services
│   │   ├── cli.py               # Admin CLI (init-db, create-super-admin)
│   │   └── db_seed.py           # Idempotent role & baseline metadata seeding
│   └── tests/                   # Pytest suite (visits, overlaps, locking, RBAC, integration)
└── frontend/                    # Next.js 15 + TypeScript + Tailwind CSS + PWA
    ├── public/                  # manifest.json, sw.js (Service Worker), Karnataka Prisons assets
    └── src/app/
        ├── login/               # Direct Login (Super Admin & Constable)
        ├── visits/              # Admin Visit Dashboard, Allotment Form & Records/Shifts
        └── constable/           # Mobile-friendly Constable Assignment & Notification Dashboard
```

---

## Quick Start (PostgreSQL + Local / Mobile LAN)

### 1. Configure Environment (`.env`)

Copy `.env.example` to `.env` in `A:\PRISON360\` and set your PostgreSQL connection string:

```env
DATABASE_URL=postgresql+psycopg://postgres:YOUR_PASSWORD@localhost:5432/prisoner
INTEGRATION_API_KEY=your-secret-integration-api-key
```

### 2. Initialize Database, Run Migrations & Create Super Admin

```powershell
cd A:\PRISON360\backend
.\.venv\Scripts\python.exe -m app.cli init-db
.\.venv\Scripts\alembic.exe upgrade head
.\.venv\Scripts\python.exe -m app.cli create-super-admin --email admin@karnataka.gov.in --name "Super Admin" --password "YourPassword@2026"
```

### 3. Start the Backend (FastAPI)

```powershell
cd A:\PRISON360\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

- Interactive OpenAPI docs: `http://localhost:8000/docs`

### 4. Start the Frontend (Next.js + PWA)

```powershell
cd A:\PRISON360\frontend
npm install
npx next dev -H 0.0.0.0 -p 3000
```

- PC: `http://localhost:3000/login`
- Mobile (same Wi-Fi): `http://<YOUR-PC-IPV4>:3000/login`

---

## Prison Visit & Constable Allotment Capabilities

1. **Strict Role-Based Access (`SUPER_ADMIN` & `CONSTABLE`)**:
   - No public self-registration; only `SUPER_ADMIN` creates `CONSTABLE` accounts with login credentials.
   - `CONSTABLE` users only view and update their own assigned visits.
2. **Records & Duty Shifts (`/visits/records`)**:
   - Add, edit, search, and deactivate (never hard-delete) **Prisoners** (ID, name, photo, age, gender, block, cell, notes), **Visitors** (ID, name, phone, relationship, ID proof), **Constables** (with login), **Duty Shifts** (supports overnight shifts; stored in UTC, displayed in `Asia/Kolkata`), and **Meeting Rooms**.
3. **Allotment Form & Availability Engine (`/visits/allot`)**:
   - Dynamically filters free rooms and free on-shift constables for the selected date/time/duration (default 30 min).
   - Enforces non-overlap (`newStart < oldEnd AND newEnd > oldStart`), allows back-to-back slots (`10:00–10:30` & `10:30–11:00`), rejects past times, and prevents concurrent double-bookings or double-clicks via locking transactions and an `idempotency_key`.
4. **Visit Lifecycle & Admin Controls (`/visits` & `/constable`)**:
   - Constable workflow: `ASSIGNED → ACKNOWLEDGED → ARRIVED_AT_ROOM → COMPLETED` (no skipping; early completion frees resources).
   - Admin can **Cancel** (with reason), **Reassign** constable/room while `ASSIGNED` or `ACKNOWLEDGED` (resets to `ASSIGNED`, notifies old & new constables), inspect **History**, and send **Structured Push Notifications** to currently on-duty constables.
5. **Real-Time WebSocket & PWA Notifications**:
   - Notifications persist in PostgreSQL first, then stream live via `/api/v1/ws/notifications` with auto-reconnect, unread badge, toast popup, and Service Worker support (`sw.js`).

---

## External Integration API

`GET /api/integration/assignments/{assignmentId}`

- **Authentication**: Header `X-API-Key: <INTEGRATION_API_KEY>`
- **Response** (minimal fields only, no extra personal data):

```json
{
  "assignmentId": "7f3c2a1b-8e4d-4c21-9b10-1234567890ab",
  "prisonerId": "KPR-101",
  "visitorId": "VIS-101",
  "constableId": "CON-001",
  "roomId": "MR-01",
  "status": "ASSIGNED",
  "startTime": "2026-12-29T13:58:00Z",
  "endTime": "2026-12-29T14:28:00Z"
}
```

---

## Running Tests & Checks

```powershell
cd A:\PRISON360\backend
.\.venv\Scripts\python.exe -m pytest -v
```

```powershell
cd A:\PRISON360\frontend
npx tsc --noEmit
```
