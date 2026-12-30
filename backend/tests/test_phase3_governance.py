"""Phase 3 Governance, Traceability & Integrity Verification Tests."""

from __future__ import annotations

import io
import os
import uuid
import wave

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker


@pytest.fixture()
def gov_env(tmp_path, monkeypatch):
    db_file = tmp_path / "phase3_gov.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"

    from app.core.config import get_settings

    get_settings.cache_clear()

    from app.core.database import Base, get_db
    from app.core.security import create_access_token, hash_password
    from app.db_seed import seed_database
    import app.main as main_mod
    from app.models.entities import Prison, Prisoner, Role, User, Visitor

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

    seed_db = LocalSession()
    seed_database(seed_db)

    prison = Prison(code="CEN-GOV", name="Central Prison Gov Test", location="Bengaluru")
    seed_db.add(prison)
    seed_db.flush()

    prisoner = Prisoner(
        prisoner_code="KPR-301",
        official_ref="OFF-301",
        full_name="Test Prisoner 301",
        prison_id=prison.id,
        block_ward="Block C",
        cell_number="Cell 04",
    )
    visitor = Visitor(
        visitor_code="VIS-301",
        full_name="Test Visitor 301",
        relationship_type="Sister",
        phone="9876500301",
        id_proof_type="Aadhaar",
        id_proof_number="554433221100",
    )
    seed_db.add_all([prisoner, visitor])
    seed_db.flush()
    prisoner_id = prisoner.id
    visitor_id = visitor.id

    def _mk_user(role_code: str, email: str, name: str):
        role = seed_db.query(Role).filter(Role.code == role_code).first()
        u = User(
            id=str(uuid.uuid4()),
            email=email,
            full_name=name,
            badge_number=role_code[:4] + "-301",
            prison_id=prison.id,
            role_id=role.id,
            password_hash=hash_password("TestPass!2026"),
            is_active=True,
        )
        seed_db.add(u)
        seed_db.flush()
        tok = create_access_token(u.id, role.code)
        return u.id, {"Authorization": f"Bearer {tok}"}

    admin_id, admin_h = _mk_user("ADMIN", "admin301@test.local", "Admin 301")
    case_id, case_h = _mk_user("CASE_OFFICER", "case301@test.local", "Case Officer 301")
    sup_id, sup_h = _mk_user("SUPERVISOR", "sup301@test.local", "Supervisor 301")
    mon_id, mon_h = _mk_user("MONITORING_OFFICER", "mon301@test.local", "Monitoring Officer 301")
    rec_id, rec_h = _mk_user("RECORDS_OFFICER", "rec301@test.local", "Records Officer 301")
    con_id, con_h = _mk_user("CONSTABLE", "con301@test.local", "Constable 301")
    seed_db.commit()
    seed_db.close()

    main_mod.app.dependency_overrides[get_db] = _override_db
    with TestClient(main_mod.app) as client:
        yield {
            "client": client,
            "prisoner_id": prisoner_id,
            "visitor_id": visitor_id,
            "admin_id": admin_id,
            "admin_h": admin_h,
            "case_id": case_id,
            "case_h": case_h,
            "sup_id": sup_id,
            "sup_h": sup_h,
            "mon_id": mon_id,
            "mon_h": mon_h,
            "rec_h": rec_h,
            "con_h": con_h,
        }
    main_mod.app.dependency_overrides.pop(get_db, None)
    eng.dispose()


def _make_wav_bytes() -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x10\x00" * 8000)
    return buf.getvalue()


def test_escalated_case_dual_signoff_and_review_bundle_and_integrity_demo(gov_env):
    c: TestClient = gov_env["client"]
    mon_h = gov_env["mon_h"]
    case_h = gov_env["case_h"]
    sup_h = gov_env["sup_h"]
    admin_h = gov_env["admin_h"]
    rec_h = gov_env["rec_h"]
    con_h = gov_env["con_h"]

    # 1. Monitoring officer uploads recording with a concerning statement -> auto-creates Incident
    up = c.post(
        "/api/v1/recordings/upload",
        headers=mon_h,
        files={"file": ("threat_call.wav", _make_wav_bytes(), "audio/wav")},
        data={
            "title": "Governance Trace Recording",
            "prisoner_id": gov_env["prisoner_id"],
            "visitor_id": gov_env["visitor_id"],
            "manual_transcript": "Bring papers tomorrow.\nI will kill him tonight when I get out.",
            "run_asr": "false",
        },
    )
    assert up.status_code == 201, up.text
    rec = up.json()
    rec_id = rec["id"]

    inc_list = c.get("/api/v1/incidents", headers=case_h).json()
    target_inc = next(i for i in inc_list if i["recording_id"] == rec_id)

    # 2. Case Officer escalates the case
    esc = c.patch(
        f"/api/v1/incidents/{target_inc['id']}",
        headers=case_h,
        json={"status": "ESCALATED", "officer_remarks": "Escalating credible direct threat to supervisor."},
    )
    assert esc.status_code == 200, esc.text
    esc_data = esc.json()
    assert esc_data["escalated_by_id"] == gov_env["case_id"]
    assert esc_data["escalated_at"] is not None

    # 3. Same escalating officer CANNOT approve closure alone (403)
    self_close = c.patch(
        f"/api/v1/incidents/{target_inc['id']}",
        headers=case_h,
        json={"status": "CLOSED_ACTION_TAKEN", "officer_remarks": "Trying to close my own escalation."},
    )
    assert self_close.status_code == 403
    assert "second authorised officer" in self_close.json()["detail"].lower()

    # 4. Second authorised officer (Supervisor) without closure remarks -> 400
    no_note = c.patch(
        f"/api/v1/incidents/{target_inc['id']}",
        headers=sup_h,
        json={"status": "CLOSED_ACTION_TAKEN", "officer_remarks": ""},
    )
    assert no_note.status_code == 400

    # 5. Second authorised officer (Supervisor) closes with remarks -> records BOTH decisions & timestamps
    sup_close = c.patch(
        f"/api/v1/incidents/{target_inc['id']}",
        headers=sup_h,
        json={"status": "CLOSED_ACTION_TAKEN", "officer_remarks": "Verified audio & notified block supervisor."},
    )
    assert sup_close.status_code == 200, sup_close.text
    closed = sup_close.json()
    assert closed["status"] == "CLOSED_ACTION_TAKEN"
    assert closed["escalated_by_id"] == gov_env["case_id"]
    assert closed["closure_approved_by_id"] == gov_env["sup_id"]
    assert closed["escalated_at"] is not None
    assert closed["closure_approved_at"] is not None
    actions = [h["action"] for h in closed["review_history"]]
    assert "STATUS_ESCALATED" in actions
    assert "STATUS_CLOSED_ACTION_TAKEN" in actions

    # 6. Non-destructive Integrity Demo leaves original vault file untouched
    demo = c.post(f"/api/v1/recordings/{rec_id}/integrity-demo", headers=sup_h)
    assert demo.status_code == 200, demo.text
    demo_json = demo.json()
    assert demo_json["original_verified"] is True
    assert demo_json["tampered_copy_verified"] is False
    assert demo_json["tampered_copy_sha256"] != demo_json["original_sha256"]
    assert demo_json["original_untouched"] is True

    # Confirm real original recording STILL passes verify-integrity
    ver_after = c.post(f"/api/v1/recordings/{rec_id}/verify-integrity", headers=sup_h)
    assert ver_after.status_code == 200
    assert ver_after.json()["verified"] is True

    # 7. Review & Handover Bundle: authorised staff ok, non-authorised blocked; honest naming (not court-ready)
    assert c.get(f"/api/v1/reports/review-bundle/{rec_id}", headers=rec_h).status_code == 403
    assert c.get(f"/api/v1/reports/review-bundle/{rec_id}", headers=con_h).status_code == 403
    bundle = c.get(f"/api/v1/reports/review-bundle/{rec_id}", headers=sup_h)
    assert bundle.status_code == 200
    body = bundle.text
    assert "Review &amp; Handover Bundle" in body
    assert "Court-Ready" not in body
    assert "Government of Karnataka" not in body
    assert rec["reference_code"] in body
    assert "VERIFIED" in body
    assert "Case Officer 301" in body
    assert "Supervisor 301" in body

    # 8. Retention & Deletion Governance: uploader CANNOT delete escalated/closed case recording; Admin CAN
    pol = c.get("/api/v1/recordings/retention-policy", headers=sup_h)
    assert pol.status_code == 200
    assert pol.json()["retention_days_default"] == 365
    assert "ADMIN" in pol.json()["who_can_authorise_deletion"]

    del_denied = c.delete(f"/api/v1/recordings/{rec_id}", headers=mon_h)
    assert del_denied.status_code == 403

    del_ok = c.delete(f"/api/v1/recordings/{rec_id}", headers=admin_h)
    assert del_ok.status_code == 204


def test_visitor_history_role_restriction_and_access_trail(gov_env):
    c: TestClient = gov_env["client"]
    pid = gov_env["prisoner_id"]

    # Records officer & constable cannot access prisoner conversation/visitor history
    assert c.get("/api/v1/visitor-history/prisoners", headers=gov_env["rec_h"]).status_code == 403
    assert c.get(f"/api/v1/visitor-history?prisoner_id={pid}", headers=gov_env["rec_h"]).status_code == 403
    assert c.get(f"/api/v1/visitor-history?prisoner_id={pid}", headers=gov_env["con_h"]).status_code == 403

    # Case officer opens record with stated reason -> logged & returned in access_history
    res = c.get(
        f"/api/v1/visitor-history?prisoner_id={pid}&access_reason=Escalated%20threat%20investigation",
        headers=gov_env["case_h"],
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert len(data["access_history"]) >= 1
    latest = data["access_history"][0]
    assert latest["actor_name"] == "Case Officer 301"
    assert latest["actor_role"] == "CASE_OFFICER"
    assert latest["access_reason"] == "Escalated threat investigation"
