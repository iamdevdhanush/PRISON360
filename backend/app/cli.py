"""CLI utilities for PRISON360 administration (e.g. creating the first SUPER_ADMIN)."""

from __future__ import annotations

import argparse
import getpass
import json
import sys
from pathlib import Path

from app.core.database import Base, SessionLocal, engine
from app.core.security import hash_password
from app.db_seed import seed_database
from app.models.entities import Prison, Prisoner, Role, Room, User, Visitor


def create_super_admin(email: str, password: str, full_name: str, facility: str) -> int:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_database(db)
        role = db.query(Role).filter(Role.code == "SUPER_ADMIN").first()
        if not role:
            print("Error: SUPER_ADMIN role not found.", file=sys.stderr)
            return 1

        existing = db.query(User).filter(User.email == email.strip().lower()).first()
        if existing:
            print(f"Error: User with email '{email}' already exists.", file=sys.stderr)
            return 1

        user = User(
            email=email.strip().lower(),
            full_name=full_name.strip(),
            badge_number="SUPER-ADMIN-01",
            facility=facility.strip() or "Karnataka Prisons HQ",
            password_hash=hash_password(password),
            role_id=role.id,
            is_active=True,
        )
        db.add(user)
        db.commit()
        print(f"SUPER_ADMIN created successfully: {user.email} (id={user.id})")
        return 0
    finally:
        db.close()


def init_postgres_db() -> int:
    from urllib.parse import urlparse
    import psycopg
    from app.core.config import get_settings

    settings = get_settings()
    if settings.is_sqlite:
        print("DATABASE_URL is SQLite; no PostgreSQL database creation needed.")
        return 0

    parsed = urlparse(settings.database_url.replace("+psycopg", ""))
    db_name = parsed.path.lstrip("/")
    if not db_name:
        print("Error: No database name found in DATABASE_URL.", file=sys.stderr)
        return 1

    conn = psycopg.connect(
        host=parsed.hostname or "localhost",
        port=parsed.port or 5432,
        user=parsed.username,
        password=parsed.password,
        dbname="postgres",
        autocommit=True,
    )
    try:
        exists = conn.execute(
            "SELECT 1 FROM pg_database WHERE datname = %s", (db_name,)
        ).fetchone()
        if exists:
            print(f"Database '{db_name}' already exists.")
        else:
            conn.execute(f'CREATE DATABASE "{db_name}"')
            print(f"Database '{db_name}' created successfully.")
    finally:
        conn.close()
    return 0


def seed_visit_demo() -> int:
    """Idempotently seed SUPER_ADMIN, 10 constables, rooms, prisoners, visitors, and shifts."""
    import os
    import secrets
    from datetime import datetime, timedelta, timezone
    from app.models.entities import Constable, DutyShift, Prisoner, Room, Visitor
    from app.schemas.visits import ConstableCreate, DutyShiftCreate, RoomCreate, VisitPrisonerCreate, VisitorCreate
    from app.services.visit_service import VisitService

    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_database(db)
        svc = VisitService(db)

        admin_pwd = (os.getenv("SEED_SUPER_ADMIN_PASSWORD") or "").strip() or secrets.token_urlsafe(18)
        const_pwd_default = (os.getenv("SEED_CONSTABLE_PASSWORD") or "").strip()

        sa_role = db.query(Role).filter(Role.code == "SUPER_ADMIN").first()
        admin = db.query(User).filter(User.email == "admin@karnataka.gov.in").first()
        if not admin and sa_role:
            admin = User(
                email="admin@karnataka.gov.in",
                full_name="Super Admin",
                badge_number="SUPER-ADMIN-01",
                facility="Karnataka Prisons HQ",
                password_hash=hash_password(admin_pwd),
                role_id=sa_role.id,
                is_active=True,
            )
            db.add(admin)
            db.commit()
            db.refresh(admin)
            src = "SEED_SUPER_ADMIN_PASSWORD" if os.getenv("SEED_SUPER_ADMIN_PASSWORD") else "generated random"
            print(f"Created SUPER_ADMIN: admin@karnataka.gov.in (password source: {src})")
        else:
            print("SUPER_ADMIN already exists: admin@karnataka.gov.in")

        constables_data = [
            ("CON-001", "Ramesh Naik", "KPR-BG-101", "9845011001", "ramesh.naik@karnataka.gov.in"),
            ("CON-002", "Suresh Gowda", "KPR-BG-102", "9845011002", "suresh.gowda@karnataka.gov.in"),
            ("CON-003", "Mahesh Kulkarni", "KPR-BG-103", "9845011003", "mahesh.kulkarni@karnataka.gov.in"),
            ("CON-004", "Prakash Shetty", "KPR-BG-104", "9845011004", "prakash.shetty@karnataka.gov.in"),
            ("CON-005", "Vinay Hegde", "KPR-BG-105", "9845011005", "vinay.hegde@karnataka.gov.in"),
            ("CON-006", "Kiran Patil", "KPR-BG-106", "9845011006", "kiran.patil@karnataka.gov.in"),
            ("CON-007", "Santosh Rao", "KPR-BG-107", "9845011007", "santosh.rao@karnataka.gov.in"),
            ("CON-008", "Deepak Joshi", "KPR-BG-108", "9845011008", "deepak.joshi@karnataka.gov.in"),
            ("CON-009", "Manjunath Bhat", "KPR-BG-109", "9845011009", "manjunath.bhat@karnataka.gov.in"),
            ("CON-010", "Anil Deshmukh", "KPR-BG-110", "9845011010", "anil.deshmukh@karnataka.gov.in"),
        ]
        now_utc = datetime.now(timezone.utc).replace(second=0, microsecond=0)
        for code, name, badge, phone, email in constables_data:
            c = db.query(Constable).filter(Constable.constable_code == code).first()
            if not c:
                out = svc.create_constable(
                    ConstableCreate(
                        constable_code=code, full_name=name, badge_number=badge,
                        phone=phone, email=email, password=const_pwd_default or secrets.token_urlsafe(18),
                    )
                )
                c = db.query(Constable).filter(Constable.id == out.id).first()
            if c and not db.query(DutyShift).filter(DutyShift.constable_id == c.id, DutyShift.is_active == True).first():  # noqa: E712
                svc.create_shift(
                    DutyShiftCreate(
                        constable_id=c.id,
                        start_time=now_utc - timedelta(hours=1),
                        end_time=now_utc + timedelta(hours=23),
                    )
                )

        for code, name, age, gender, block, cell, notes in [
            ("KPR-101", "Raghavendra M", 32, "Male", "Block A", "Cell 04", "Under trial - IPC 302, 307"),
            ("KPR-102", "Basavaraj K", 29, "Male", "Block B", "Cell 11", "Remand prisoner - routine family visit"),
            ("KPR-103", "Nagaraj S", 38, "Male", "Block C", "Cell 07", "High-security wing - advocate visit"),
        ]:
            if not db.query(Prisoner).filter(Prisoner.prisoner_code == code).first():
                svc.create_prisoner(
                    VisitPrisonerCreate(
                        prisoner_code=code, full_name=name, age=age, gender=gender,
                        block_ward=block, cell_number=cell, admin_notes=notes,
                    ),
                    admin,
                )

        for code, name, phone, rel, id_t, id_n in [
            ("VIS-101", "Manjunatha M", "9845022001", "Father", "Aadhaar", "4512-8890-1123"),
            ("VIS-102", "Lakshmi Devi", "9845022002", "Wife", "Aadhaar", "7721-3345-9081"),
            ("VIS-103", "Adv. Harish Rao", "9845022003", "Advocate", "Bar Council ID", "KAR/2018/4412"),
        ]:
            if not db.query(Visitor).filter(Visitor.visitor_code == code).first():
                svc.create_visitor(
                    VisitorCreate(
                        visitor_code=code, full_name=name, phone=phone,
                        relationship_type=rel, id_proof_type=id_t, id_proof_number=id_n,
                    )
                )

        for num, loc in [
            ("MR-01", "Ground Floor, Visitors Block"),
            ("MR-02", "Ground Floor, Visitors Block"),
            ("MR-03", "First Floor, Legal Interview Wing"),
        ]:
            if not db.query(Room).filter(Room.room_number == num).first():
                svc.create_room(RoomCreate(room_number=num, location=loc))

        print("Seed complete: Super Admin, 10 Constables + shifts, 3 Prisoners, 3 Visitors, 3 Rooms ready.")
        return 0
    finally:
        db.close()


def export_records_json(out_path: str) -> int:
    """Export prisons, prisoners (criminal details), rooms, and visitors to a portable JSON file."""
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        data = {
            "prisons": [
                {"code": p.code, "name": p.name, "location": p.location, "is_active": p.is_active}
                for p in db.query(Prison).all()
            ],
            "prisoners": [
                {
                    "prisoner_code": p.prisoner_code,
                    "official_ref": p.official_ref,
                    "full_name": p.full_name,
                    "prison_code": p.prison.code if p.prison else "KPR-DEFAULT",
                    "block_ward": p.block_ward,
                    "cell_number": p.cell_number,
                    "age": p.age,
                    "gender": p.gender,
                    "admission_date": p.admission_date,
                    "crime_category": p.crime_category,
                    "ipc_sections": p.ipc_sections,
                    "case_number": p.case_number,
                    "custody_type": p.custody_type,
                    "risk_level": p.risk_level,
                    "record_status": p.record_status,
                    "is_active": p.is_active,
                    "calling_allowed": p.calling_allowed,
                    "admin_notes": p.admin_notes,
                }
                for p in db.query(Prisoner).all()
            ],
            "rooms": [
                {"room_number": r.room_number, "location": r.location, "is_active": r.is_active}
                for r in db.query(Room).all()
            ],
            "visitors": [
                {
                    "visitor_code": v.visitor_code,
                    "full_name": v.full_name,
                    "phone": v.phone,
                    "relationship_type": v.relationship_type,
                    "id_proof_type": v.id_proof_type,
                    "id_proof_number": v.id_proof_number,
                    "is_active": v.is_active,
                }
                for v in db.query(Visitor).all()
            ],
        }
        Path(out_path).write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        print(
            f"Exported {len(data['prisons'])} prisons, {len(data['prisoners'])} prisoners, "
            f"{len(data['rooms'])} rooms, {len(data['visitors'])} visitors to {out_path}"
        )
        return 0
    finally:
        db.close()


def import_records_json(in_path: str) -> int:
    """Import prisons, prisoners (criminal details), rooms, and visitors idempotently from JSON."""
    p_file = Path(in_path)
    if not p_file.is_file():
        print(f"Error: File not found: {in_path}", file=sys.stderr)
        return 1
    data = json.loads(p_file.read_text(encoding="utf-8"))
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_database(db)
        prison_by_code = {}
        for pr in data.get("prisons", []):
            existing = db.query(Prison).filter(Prison.code == pr["code"]).first()
            if not existing:
                existing = Prison(**pr)
                db.add(existing)
                db.flush()
            prison_by_code[existing.code] = existing
        default_prison = db.query(Prison).first()
        if not default_prison:
            default_prison = Prison(code="KPR-DEFAULT", name="Central Prison", location="Karnataka", is_active=True)
            db.add(default_prison)
            db.flush()

        added_p = 0
        for row in data.get("prisoners", []):
            if db.query(Prisoner).filter(Prisoner.prisoner_code == row["prisoner_code"]).first():
                continue
            pr_obj = prison_by_code.get(row.get("prison_code") or "") or default_prison
            db.add(
                Prisoner(
                    prisoner_code=row["prisoner_code"],
                    official_ref=row.get("official_ref") or row["prisoner_code"],
                    full_name=row["full_name"],
                    prison_id=pr_obj.id,
                    block_ward=row.get("block_ward") or "",
                    cell_number=row.get("cell_number") or "",
                    age=row.get("age"),
                    gender=row.get("gender"),
                    admission_date=row.get("admission_date"),
                    crime_category=row.get("crime_category") or "",
                    ipc_sections=row.get("ipc_sections") or "",
                    case_number=row.get("case_number") or row.get("official_ref") or row["prisoner_code"],
                    custody_type=row.get("custody_type") or "Under-trial",
                    risk_level=row.get("risk_level") or "STANDARD",
                    record_status=row.get("record_status") or "ACTIVE",
                    is_active=bool(row.get("is_active", True)),
                    calling_allowed=bool(row.get("calling_allowed", True)),
                    admin_notes=row.get("admin_notes") or "",
                )
            )
            added_p += 1

        added_r = 0
        for rm in data.get("rooms", []):
            if not db.query(Room).filter(Room.room_number == rm["room_number"]).first():
                db.add(Room(**rm))
                added_r += 1

        added_v = 0
        for vis in data.get("visitors", []):
            if not db.query(Visitor).filter(Visitor.visitor_code == vis["visitor_code"]).first():
                db.add(Visitor(**vis))
                added_v += 1

        db.commit()
        print(f"Imported {added_p} prisoners, {added_r} rooms, {added_v} visitors from {in_path}")
        return 0
    finally:
        db.close()


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description="PRISON360 Admin CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("init-db", help="Create the PostgreSQL database configured in DATABASE_URL if missing")
    sub.add_parser("seed-visit-demo", help="Idempotently seed Super Admin, 10 constables, rooms, prisoners, visitors & shifts")
    sub.add_parser("seed-visitor-history-demo", help="Idempotently seed 1 demo prisoner, 3 visitors, 5 dated visits & 5 synthetic WAV recordings")
    sub.add_parser("seed-prisoners-showcase", help="Idempotently push 10 prisoner records ONLY (no static visitors)")

    exp = sub.add_parser("export-records", help="Export prisons, prisoners, rooms, and visitors to a portable JSON file")
    exp.add_argument("--out", default="records_export.json", help="Output JSON file path")
    imp = sub.add_parser("import-records", help="Import prisons, prisoners, rooms, and visitors from JSON into this DB")
    imp.add_argument("--file", default="records_export.json", help="Input JSON file path")

    sa = sub.add_parser("create-super-admin", help="Create the initial SUPER_ADMIN account")
    sa.add_argument("--email", required=True, help="Login email / ID for Super Admin")
    sa.add_argument("--name", default="Super Administrator", help="Full name")
    sa.add_argument("--facility", default="Karnataka Prisons HQ", help="Facility / Range")
    sa.add_argument("--password", default=None, help="Password (min 8 chars; prompted if omitted)")

    args = parser.parse_args()
    if args.command == "init-db":
        return init_postgres_db()
    if args.command == "seed-visit-demo":
        return seed_visit_demo()
    if args.command == "seed-visitor-history-demo":
        from app.services.visitor_history_demo import seed_visitor_history_demo

        Base.metadata.create_all(bind=engine)
        db = SessionLocal()
        try:
            res = seed_visitor_history_demo(db)
            print(res["message"])
            return 0
        finally:
            db.close()
    if args.command == "seed-prisoners-showcase":
        from app.services.visitor_history_demo import seed_prisoners_showcase

        Base.metadata.create_all(bind=engine)
        db = SessionLocal()
        try:
            res = seed_prisoners_showcase(db)
            print(res)
            return 0
        finally:
            db.close()
    if args.command == "export-records":
        return export_records_json(args.out)
    if args.command == "import-records":
        return import_records_json(args.file)
    if args.command == "create-super-admin":
        password = args.password
        if not password:
            password = getpass.getpass("Enter Super Admin password (min 8 chars): ")
        if len(password) < 8:
            print("Error: Password must be at least 8 characters.", file=sys.stderr)
            return 1
        return create_super_admin(args.email, password, args.name, args.facility)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
