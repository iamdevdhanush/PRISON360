"""End-to-end tests for Prison Records: Bootstrap, New Admission, Cell Capacity, Transfer History, and Prisoner 360°."""

from __future__ import annotations

import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker


@pytest.fixture()
def records_env(tmp_path, monkeypatch):
    db_file = tmp_path / "prison_records_test.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"

    from app.core.config import get_settings

    get_settings.cache_clear()

    from app.core.database import Base, get_db
    from app.core.security import create_access_token, hash_password
    from app.db_seed import seed_database
    import app.main as main_mod
    from app.models.entities import (
        Alert,
        Assignment,
        Constable,
        Detection,
        Incident,
        LiveSession,
        Prison,
        PrisonCell,
        Prisoner,
        Recording,
        Role,
        Room,
        User,
        Visitor,
    )
    from app.services.prison_records import bootstrap_facility_records_if_empty

    eng = create_engine(
        f"sqlite:///{db_file.as_posix()}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(bind=eng)
    LocalSession = sessionmaker(autocommit=False, autoflush=False, bind=eng)

    monkeypatch.setattr(main_mod, "engine", eng)
    monkeypatch.setattr(main_mod, "SessionLocal", LocalSession)
    monkeypatch.setattr(main_mod, "ensure_additive_columns", lambda: None)

    def _override_db():
        db = LocalSession()
        try:
            yield db
        finally:
            db.close()

    main_mod.app.dependency_overrides[get_db] = _override_db

    seed_db = LocalSession()
    seed_database(seed_db)
    bootstrap_facility_records_if_empty(seed_db)

    roles = {r.code: r for r in seed_db.query(Role).all()}

    def _mk_user(email: str, name: str, role_code: str, badge: str) -> User:
        u = User(
            id=str(uuid.uuid4()),
            email=email,
            full_name=name,
            badge_number=badge,
            facility="KPR-DEFAULT",
            password_hash=hash_password("StrongTestPass123!"),
            role_id=roles[role_code].id,
            is_active=True,
        )
        seed_db.add(u)
        seed_db.flush()
        return u

    admin = _mk_user("admin.test@prison360.local", "Super Admin Test", "SUPER_ADMIN", "SA-01")
    rec_officer = _mk_user("records.test@prison360.local", "Records Officer Test", "RECORDS_OFFICER", "RO-01")
    auditor = _mk_user("auditor.test@prison360.local", "Auditor Test", "AUDITOR", "AU-01")
    con_user = _mk_user("constable.test@prison360.local", "Constable Test", "CONSTABLE", "CON-99")

    prison = seed_db.query(Prison).first()
    assert prison is not None

    c_full_block = PrisonCell(
        id=str(uuid.uuid4()),
        cell_code="KPR-TEST-CAP1",
        prison_id=prison.id,
        block_ward="Block T",
        cell_number="Cell 98",
        capacity=1,
        is_active=True,
    )
    c_dest = PrisonCell(
        id=str(uuid.uuid4()),
        cell_code="KPR-TEST-DEST",
        prison_id=prison.id,
        block_ward="Block T",
        cell_number="Cell 99",
        capacity=2,
        is_active=True,
    )
    seed_db.add_all([c_full_block, c_dest])
    seed_db.flush()

    constable = Constable(
        constable_code="CON-TST-01",
        user_id=con_user.id,
        full_name="Constable Test",
        badge_number="CON-99",
        phone="9999999999",
        is_active=True,
    )
    room = seed_db.query(Room).first()
    visitor = seed_db.query(Visitor).first()
    seed_db.add(constable)
    seed_db.commit()

    yield {
        "client": TestClient(main_mod.app),
        "db_factory": LocalSession,
        "prison": prison,
        "cell_cap1": c_full_block,
        "cell_dest": c_dest,
        "room": room,
        "visitor": visitor,
        "constable": constable,
        "admin": admin,
        "rec_officer": rec_officer,
        "auditor": auditor,
        "admin_token": create_access_token(admin.id, "SUPER_ADMIN"),
        "rec_token": create_access_token(rec_officer.id, "RECORDS_OFFICER"),
        "auditor_token": create_access_token(auditor.id, "AUDITOR"),
        "models": {
            "Alert": Alert,
            "Assignment": Assignment,
            "Detection": Detection,
            "Incident": Incident,
            "LiveSession": LiveSession,
            "Prisoner": Prisoner,
            "Recording": Recording,
        },
    }

    main_mod.app.dependency_overrides.clear()
    seed_db.close()
    eng.dispose()


def test_fresh_laptop_bootstrap_loads_records_and_cells(records_env):
    client: TestClient = records_env["client"]
    headers = {"Authorization": f"Bearer {records_env['admin_token']}"}

    r_list = client.get("/api/v1/prisoners", headers=headers)
    assert r_list.status_code == 200
    prisoners = r_list.json()
    assert len(prisoners) >= 14  # bootstrapped automatically from records_export.json

    r_cells = client.get("/api/v1/cells", headers=headers)
    assert r_cells.status_code == 200
    cells = r_cells.json()
    assert len(cells) >= 10

    # Verify opening Prisoner 360 works for bootstrapped prisoners
    first_id = prisoners[0]["id"]
    r_360 = client.get(f"/api/v1/prisoners/{first_id}/360", headers=headers)
    assert r_360.status_code == 200
    assert r_360.json()["prisoner"]["id"] == first_id


def test_complete_admission_capacity_transfer_and_360_flow(records_env):
    client: TestClient = records_env["client"]
    admin_hdr = {"Authorization": f"Bearer {records_env['admin_token']}"}
    rec_hdr = {"Authorization": f"Bearer {records_env['rec_token']}"}
    aud_hdr = {"Authorization": f"Bearer {records_env['auditor_token']}"}

    prison = records_env["prison"]
    cell1 = records_env["cell_cap1"]
    cell_dest = records_env["cell_dest"]

    # 1. Register a new arrival (initial cell_cap1 has capacity=1)
    r_adm = client.post(
        "/api/v1/prisoners",
        headers=rec_hdr,
        json={
            "prisoner_code": "KPR-NEW-901",
            "official_ref": "ADM-2026-901",
            "full_name": "Arjun Nair",
            "prison_id": prison.id,
            "cell_id": cell1.id,
            "admission_date": "2026-12-30",
            "custody_type": "Under-trial",
        },
    )
    assert r_adm.status_code == 201
    new_prisoner = r_adm.json()
    pid = new_prisoner["id"]
    assert new_prisoner["prisoner_code"] == "KPR-NEW-901"
    assert new_prisoner["cell_id"] == cell1.id
    assert new_prisoner["block_ward"] == "Block T"
    assert new_prisoner["cell_number"] == "Cell 98"
    assert new_prisoner["cell_occupancy"] == 1

    # 2. Duplicate official_ref or prison ID is blocked before saving
    r_dup = client.post(
        "/api/v1/prisoners",
        headers=rec_hdr,
        json={
            "prisoner_code": "KPR-NEW-901",
            "official_ref": "ADM-2026-901",
            "full_name": "Arjun Duplicate",
            "prison_id": prison.id,
            "cell_id": cell_dest.id,
            "admission_date": "2026-12-30",
        },
    )
    assert r_dup.status_code == 409

    # 3. Over-capacity assignment to cell1 (capacity=1, already 1 occupant) is prevented
    r_over = client.post(
        "/api/v1/prisoners",
        headers=rec_hdr,
        json={
            "prisoner_code": "KPR-NEW-902",
            "official_ref": "ADM-2026-902",
            "full_name": "Second Arrival",
            "prison_id": prison.id,
            "cell_id": cell1.id,
            "admission_date": "2026-12-30",
        },
    )
    assert r_over.status_code == 409
    assert "full capacity" in r_over.json()["detail"].lower()

    # 4. Auditor (read-only) cannot transfer or create admission
    r_aud_denied = client.post(
        f"/api/v1/prisoners/{pid}/transfer",
        headers=aud_hdr,
        json={"to_cell_id": cell_dest.id, "reason": "Unauthorized attempt"},
    )
    assert r_aud_denied.status_code == 403

    # 5. Transfer new arrival to cell_dest with time, reason, and approving officer
    r_xfer = client.post(
        f"/api/v1/prisoners/{pid}/transfer",
        headers=admin_hdr,
        json={
            "to_cell_id": cell_dest.id,
            "moved_at": "2026-12-30T10:15:00+05:30",
            "reason": "Medical wing segregation transfer",
            "approving_officer_id": records_env["admin"].id,
        },
    )
    assert r_xfer.status_code == 200
    xfer_data = r_xfer.json()
    assert xfer_data["prisoner"]["cell_id"] == cell_dest.id
    assert xfer_data["prisoner"]["cell_number"] == "Cell 99"

    # Connect visit, live call, recording, alert, and incident to the same prisoner
    db = records_env["db_factory"]()
    models = records_env["models"]
    now = datetime.now(timezone.utc)
    asgn = models["Assignment"](
        assignment_code="ASN-TEST-901",
        prisoner_id=pid,
        visitor_id=records_env["visitor"].id,
        constable_id=records_env["constable"].id,
        room_id=records_env["room"].id,
        start_time=now + timedelta(minutes=30),
        end_time=now + timedelta(minutes=60),
        status="ASSIGNED",
        idempotency_key=f"test-{uuid.uuid4()}",
        created_by_id=records_env["admin"].id,
    )
    sess = models["LiveSession"](
        session_code="LIVE-TEST-901",
        prison_id=prison.id,
        prisoner_id=pid,
        status="STOPPED",
        operator_id=records_env["admin"].id,
    )
    rec = models["Recording"](
        reference_code="REC-TEST-901",
        title="Test Booth Recording",
        original_filename="test.wav",
        prison_id=prison.id,
        prisoner_id=pid,
        uploaded_by_id=records_env["admin"].id,
    )
    db.add_all([asgn, sess, rec])
    db.flush()
    det = models["Detection"](
        recording_id=rec.id,
        category_code="THREAT",
        category_name="Threat",
        priority="HIGH",
        transcript_excerpt="Test excerpt",
        explanation="Test explanation",
    )
    db.add(det)
    db.flush()
    al = models["Alert"](
        alert_code="ALT-TEST-901",
        detection_id=det.id,
        recording_id=rec.id,
        category_code="THREAT",
        category_name="Threat",
        priority="HIGH",
        summary="Test alert",
        excerpt="Test excerpt",
    )
    inc = models["Incident"](
        reference_code="INC-TEST-901",
        recording_id=rec.id,
        title="Test Incident",
        category_code="THREAT",
        category_name="Threat",
        priority="HIGH",
    )
    db.add_all([al, inc])
    db.commit()
    db.close()

    # 6. Verify Prisoner 360 as Super Admin: current cell, previous assignment, connected records & audit log
    r_360_admin = client.get(f"/api/v1/prisoners/{pid}/360", headers=admin_hdr)
    assert r_360_admin.status_code == 200
    d_admin = r_360_admin.json()
    assert d_admin["prisoner"]["cell_id"] == cell_dest.id
    assert d_admin["prisoner"]["cell_number"] == "Cell 99"
    assert len(d_admin["movements"]) == 2
    assert d_admin["movements"][0]["to_cell_number"] == "Cell 99"
    assert d_admin["movements"][0]["from_cell_number"] == "Cell 98"
    assert d_admin["movements"][0]["reason"] == "Medical wing segregation transfer"
    assert d_admin["movements"][0]["approving_officer_name"] == "Super Admin Test"
    assert d_admin["movements"][1]["to_cell_number"] == "Cell 98"  # previous assignment preserved!
    assert len(d_admin["visits"]) == 1
    assert len(d_admin["calls"]) == 1
    assert len(d_admin["recordings"]) == 1
    assert len(d_admin["alerts"]) == 1
    assert len(d_admin["incidents"]) == 1
    event_types = [h["event_type"] for h in d_admin["history"]]
    assert "CELL_TRANSFERRED" in event_types
    assert "PRISONER_REGISTERED" in event_types

    # 7. Verify RBAC in Prisoner 360 as Records Officer (cannot view monitoring calls/alerts/incidents)
    r_360_rec = client.get(f"/api/v1/prisoners/{pid}/360", headers=rec_hdr)
    assert r_360_rec.status_code == 200
    d_rec = r_360_rec.json()
    assert d_rec["permissions"]["can_view_calls"] is False
    assert d_rec["permissions"]["can_view_reviews"] is False
    assert d_rec["calls"] == []
    assert d_rec["recordings"] == []
    assert d_rec["alerts"] == []
    assert d_rec["incidents"] == []
    assert len(d_rec["movements"]) == 2

    # 8. Filter by cell_id and status works
    r_filt = client.get(f"/api/v1/prisoners?cell_id={cell_dest.id}&status=ACTIVE", headers=admin_hdr)
    assert r_filt.status_code == 200
    assert any(p["id"] == pid for p in r_filt.json())

    # 9. Super Admin PostgreSQL Tables viewer requires search (no open dump), returns redacted rows on search
    r_db_empty = client.get("/api/v1/admin/db-tables?table=users", headers=admin_hdr)
    assert r_db_empty.status_code == 200
    assert r_db_empty.json()["selected"]["row_count"] >= 4
    assert r_db_empty.json()["selected"]["rows"] == []

    r_db_admin = client.get("/api/v1/admin/db-tables?table=users&search=admin.test", headers=admin_hdr)
    assert r_db_admin.status_code == 200
    db_payload = r_db_admin.json()
    assert db_payload["selected"]["name"] == "users"
    assert len(db_payload["selected"]["rows"]) == 1
    col_names = [c["name"] for c in db_payload["selected"]["columns"]]
    assert "password_hash" not in col_names
    assert "email" in col_names

    r_db_denied = client.get("/api/v1/admin/db-tables?table=prisoners", headers=rec_hdr)
    assert r_db_denied.status_code == 403
