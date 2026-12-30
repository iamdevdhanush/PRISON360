"""Shared helpers for Prison Cells, occupancy checks, movement history, and clean startup record seeding."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.entities import CellMovement, Prison, PrisonCell, Prisoner, Room, Visitor
from app.schemas.api import CellOccupantSummary, PrisonCellOut

RECORDS_EXPORT_PATH = Path(__file__).resolve().parents[2] / "records_export.json"

DEFAULT_WING_CELLS = [
    ("Block A", "Cell 01", 2),
    ("Block A", "Cell 04", 2),
    ("Block B", "Cell 09", 2),
    ("Block B", "Cell 11", 2),
    ("Block B", "Cell 14", 2),
    ("Block C", "Cell 07", 2),
    ("Block D", "Cell 03", 2),
    ("Block D", "Cell 12", 2),
    ("Admission Wing", "Cell 01", 4),
]


def make_cell_code(prison_code: str, block_ward: str, cell_number: str) -> str:
    p_slug = re.sub(r"[^A-Z0-9]+", "-", (prison_code or "KPR").upper()).strip("-")
    b_slug = re.sub(r"[^A-Z0-9]+", "-", (block_ward or "BLK").upper()).strip("-")
    c_slug = re.sub(r"[^A-Z0-9]+", "-", (cell_number or "C01").upper()).strip("-")
    return f"{p_slug}-{b_slug}-{c_slug}"[:60]


def cell_occupancy_count(db: Session, cell_id: str) -> int:
    """Count active prisoners currently assigned to a cell."""
    return (
        db.query(func.count(Prisoner.id))
        .filter(
            Prisoner.cell_id == cell_id,
            Prisoner.record_status == "ACTIVE",
            Prisoner.is_active == True,  # noqa: E712
        )
        .scalar()
        or 0
    )


def serialize_cell(db: Session, cell: PrisonCell) -> PrisonCellOut:
    occupants_rows = (
        db.query(Prisoner)
        .filter(
            Prisoner.cell_id == cell.id,
            Prisoner.record_status == "ACTIVE",
            Prisoner.is_active == True,  # noqa: E712
        )
        .order_by(Prisoner.full_name.asc())
        .all()
    )
    occ = len(occupants_rows)
    avail = max(0, int(cell.capacity) - occ)
    return PrisonCellOut(
        id=cell.id,
        cell_code=cell.cell_code,
        prison_id=cell.prison_id,
        prison_code=cell.prison.code if cell.prison else "",
        block_ward=cell.block_ward,
        cell_number=cell.cell_number,
        capacity=cell.capacity,
        current_occupancy=occ,
        available_beds=avail,
        is_full=occ >= cell.capacity,
        is_active=cell.is_active,
        occupants=[
            CellOccupantSummary(
                id=p.id,
                prisoner_code=p.prisoner_code,
                full_name=p.full_name,
                record_status=p.record_status,
            )
            for p in occupants_rows
        ],
    )


def find_or_create_cell_for_prisoner(
    db: Session,
    prison: Prison,
    block_ward: str,
    cell_number: str,
    default_capacity: int = 2,
) -> Optional[PrisonCell]:
    blk = (block_ward or "").strip()
    num = (cell_number or "").strip()
    if not blk or not num:
        return None
    existing = (
        db.query(PrisonCell)
        .filter(
            PrisonCell.prison_id == prison.id,
            func.lower(PrisonCell.block_ward) == blk.lower(),
            func.lower(PrisonCell.cell_number) == num.lower(),
        )
        .first()
    )
    if existing:
        return existing

    code = make_cell_code(prison.code, blk, num)
    # Guard uniqueness if two blocks slug similarly
    if db.query(PrisonCell).filter(PrisonCell.cell_code == code).first():
        code = f"{code[:52]}-{db.query(func.count(PrisonCell.id)).scalar() or 0}"
    cell = PrisonCell(
        cell_code=code,
        prison_id=prison.id,
        block_ward=blk,
        cell_number=num,
        capacity=max(1, default_capacity),
        is_active=True,
    )
    db.add(cell)
    db.flush()
    return cell


def ensure_prison_cells_and_sync_prisoners(db: Session) -> None:
    """Idempotently ensure PrisonCell records exist for facilities/prisoners and sync cell_id + initial movement rows."""
    prisons = db.query(Prison).all()
    if not prisons:
        return

    # 1. Link every prisoner with block_ward + cell_number to a PrisonCell
    prisoners = db.query(Prisoner).all()
    prison_map = {pr.id: pr for pr in prisons}
    for p in prisoners:
        pr = prison_map.get(p.prison_id)
        if not pr:
            continue
        if p.cell_id:
            cell = db.query(PrisonCell).filter(PrisonCell.id == p.cell_id).first()
        elif p.block_ward and p.cell_number:
            cell = find_or_create_cell_for_prisoner(db, pr, p.block_ward, p.cell_number, default_capacity=2)
            if cell:
                p.cell_id = cell.id
        else:
            cell = None

        # Ensure initial movement record exists when a cell is linked
        if cell:
            has_movement = db.query(CellMovement.id).filter(CellMovement.prisoner_id == p.id).first()
            if not has_movement:
                db.add(
                    CellMovement(
                        prisoner_id=p.id,
                        from_cell_id=None,
                        from_block_ward="",
                        from_cell_number="",
                        to_cell_id=cell.id,
                        to_block_ward=cell.block_ward,
                        to_cell_number=cell.cell_number,
                        moved_at=p.created_at or datetime.now(timezone.utc),
                        reason="Initial cell assignment (synced)",
                        approving_officer_name="Prison Administration",
                        recorded_by_email="system@prison360.local",
                    )
                )

    db.flush()

    # 2. Ensure cell capacity accommodates existing synced occupants + add baseline rooms for primary prison
    primary = prisons[0]
    for blk, num, cap in DEFAULT_WING_CELLS:
        find_or_create_cell_for_prisoner(db, primary, blk, num, default_capacity=cap)

    for cell in db.query(PrisonCell).all():
        occ = cell_occupancy_count(db, cell.id)
        if occ > cell.capacity:
            cell.capacity = occ

    db.commit()


def bootstrap_facility_records_if_empty(db: Session) -> None:
    """On a fresh laptop DB with zero prisons/prisoners, import committed records_export.json and sync cells."""
    prison_count = db.query(func.count(Prison.id)).scalar() or 0
    prisoner_count = db.query(func.count(Prisoner.id)).scalar() or 0

    if prison_count == 0 and prisoner_count == 0 and RECORDS_EXPORT_PATH.is_file():
        data = json.loads(RECORDS_EXPORT_PATH.read_text(encoding="utf-8"))
        prison_by_code: dict[str, Prison] = {}
        for pr in data.get("prisons", []):
            existing = db.query(Prison).filter(Prison.code == pr["code"]).first()
            if not existing:
                existing = Prison(
                    code=pr["code"],
                    name=pr["name"],
                    location=pr.get("location") or "",
                    is_active=bool(pr.get("is_active", True)),
                )
                db.add(existing)
                db.flush()
            prison_by_code[existing.code] = existing

        default_prison = db.query(Prison).first()
        if not default_prison:
            default_prison = Prison(code="KPR-DEFAULT", name="Central Prison Facility", location="Karnataka", is_active=True)
            db.add(default_prison)
            db.flush()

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

        for rm in data.get("rooms", []):
            if not db.query(Room).filter(Room.room_number == rm["room_number"]).first():
                db.add(Room(**rm))

        for vis in data.get("visitors", []):
            if not db.query(Visitor).filter(Visitor.visitor_code == vis["visitor_code"]).first():
                db.add(Visitor(**vis))

        db.commit()

    ensure_prison_cells_and_sync_prisoners(db)
