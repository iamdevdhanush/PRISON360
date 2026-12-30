"""Service layer enforcing all availability, locking, lifecycle, and notification rules."""

from __future__ import annotations

import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import List, Optional, Tuple
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.security import hash_password
from app.models.entities import (
    Assignment,
    AssignmentHistory,
    Constable,
    DutyShift,
    Notification,
    Prisoner,
    Role,
    Room,
    User,
    Visitor,
)
from app.repositories.visit_repo import VisitRepository
from app.schemas.visits import (
    AssignmentCreate,
    AssignmentOut,
    AvailabilityOut,
    ConstableCreate,
    ConstableOut,
    ConstableUpdate,
    DutyShiftCreate,
    DutyShiftOut,
    DutyShiftUpdate,
    RoomCreate,
    RoomOut,
    RoomUpdate,
    VisitPrisonerCreate,
    VisitPrisonerUpdate,
    VisitorCreate,
    VisitorUpdate,
)

IST = ZoneInfo("Asia/Kolkata")
MAX_FAMILY_VISITS_PER_WEEK = int(os.getenv("MAX_FAMILY_VISITS_PER_WEEK", "2"))

VALID_TRANSITIONS = {
    "ASSIGNED": "ACKNOWLEDGED",
    "ACKNOWLEDGED": "ARRIVED_AT_ROOM",
    "ARRIVED_AT_ROOM": "COMPLETED",
}
FINAL_STATUSES = {"COMPLETED", "CANCELLED"}
REASSIGNABLE_STATUSES = {"ASSIGNED", "ACKNOWLEDGED"}


def is_legal_advocate_visitor(visitor: Optional[Visitor]) -> bool:
    if not visitor:
        return False
    rel = (visitor.relationship_type or "").lower()
    return any(k in rel for k in ("advocate", "lawyer", "legal", "counsel"))


def evaluate_visit_quota(
    db: Session,
    prisoner: Prisoner,
    visitor: Visitor,
    ref_time: datetime,
    exclude_assignment_id: Optional[str] = None,
) -> dict:
    limit = int(os.getenv("MAX_FAMILY_VISITS_PER_WEEK", str(MAX_FAMILY_VISITS_PER_WEEK)))
    if not prisoner.is_active:
        return {
            "allowed": False,
            "reason": "Prisoner record is inactive.",
            "used_this_week": 0,
            "limit": limit,
            "is_legal_exempt": False,
        }
    if not visitor.is_active:
        return {
            "allowed": False,
            "reason": "Visitor record is inactive / barred.",
            "used_this_week": 0,
            "limit": limit,
            "is_legal_exempt": False,
        }
    if is_legal_advocate_visitor(visitor):
        return {
            "allowed": True,
            "is_legal_exempt": True,
            "used_this_week": 0,
            "limit": limit,
            "reason": f"Legal Advocate ({visitor.relationship_type}) visits are exempt from weekly family visit quota.",
        }

    ref_utc = as_utc(ref_time)
    week_start = ref_utc - timedelta(days=7)
    q = db.query(Assignment).filter(
        Assignment.prisoner_id == prisoner.id,
        Assignment.status != "CANCELLED",
        Assignment.start_time >= week_start,
        Assignment.start_time <= ref_utc + timedelta(days=1),
    )
    if exclude_assignment_id:
        q = q.filter(Assignment.id != exclude_assignment_id)
    recent_rows = q.all()
    family_used = sum(1 for a in recent_rows if not is_legal_advocate_visitor(a.visitor))
    allowed = family_used < limit
    return {
        "allowed": allowed,
        "is_legal_exempt": False,
        "used_this_week": family_used,
        "limit": limit,
        "reason": (
            f"Within weekly limit ({family_used}/{limit} family visits used in last 7 days)."
            if allowed
            else f"Weekly family visit quota reached ({family_used}/{limit} in last 7 days). Legal advocate visits remain exempt."
        ),
    }


def as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def format_ist(dt: datetime) -> str:
    return as_utc(dt).astimezone(IST).strftime("%d %b %Y, %I:%M %p IST")


def _short_code(prefix: str) -> str:
    return f"{prefix}-{datetime.now(timezone.utc).strftime('%y%m%d')}-{uuid.uuid4().hex[:5].upper()}"


class VisitService:
    def __init__(self, db: Session) -> None:
        self.db = db
        self.repo = VisitRepository(db)

    def _begin_write_lock(self) -> None:
        """Acquire a database-level write lock for atomic availability + booking.

        - SQLite: issues BEGIN IMMEDIATE to serialize concurrent writers cleanly.
        - PostgreSQL: uses SELECT ... FOR UPDATE row locks via _lock_booking_resources()
          inside the transaction. For multi-region deployments, also consider adding
          btree_gist EXCLUDE USING gist constraints on tstzrange(start_time, end_time, '[)').
        """
        dialect = self.db.bind.dialect.name if self.db.bind is not None else "sqlite"
        if dialect == "sqlite":
            if not self.db.in_transaction():
                self.db.execute(text("BEGIN IMMEDIATE"))
            else:
                self.db.commit()
                self.db.execute(text("BEGIN IMMEDIATE"))

    def _lock_booking_resources(
        self,
        prisoner_id: Optional[str] = None,
        constable_id: Optional[str] = None,
        room_id: Optional[str] = None,
    ) -> None:
        """Acquire deterministic PostgreSQL row locks (SELECT ... FOR UPDATE) to prevent double-booking."""
        dialect = self.db.bind.dialect.name if self.db.bind is not None else "sqlite"
        if dialect != "postgresql":
            return
        if prisoner_id:
            self.db.query(Prisoner.id).filter(Prisoner.id == prisoner_id).with_for_update().first()
        if constable_id:
            self.db.query(Constable.id).filter(Constable.id == constable_id).with_for_update().first()
        if room_id:
            self.db.query(Room.id).filter(Room.id == room_id).with_for_update().first()

    def serialize_assignment(self, a: Assignment) -> AssignmentOut:
        return AssignmentOut(
            id=a.id,
            assignment_code=a.assignment_code,
            prisoner_id=a.prisoner_id,
            prisoner_code=a.prisoner.prisoner_code,
            prisoner_name=a.prisoner.full_name,
            prisoner_photo_url=a.prisoner.photo_url,
            prisoner_age=a.prisoner.age,
            prisoner_gender=a.prisoner.gender,
            prisoner_block=a.prisoner.block_ward or "",
            prisoner_cell=a.prisoner.cell_number or "",
            prisoner_notes=a.prisoner.admin_notes or "",
            visitor_id=a.visitor_id,
            visitor_code=a.visitor.visitor_code,
            visitor_name=a.visitor.full_name,
            visitor_phone=a.visitor.phone or "",
            visitor_relationship=a.visitor.relationship_type or "",
            visitor_id_proof_type=a.visitor.id_proof_type or "",
            visitor_id_proof_number=a.visitor.id_proof_number or "",
            constable_id=a.constable_id,
            constable_code=a.constable.constable_code,
            constable_name=a.constable.full_name,
            constable_badge=a.constable.badge_number,
            room_id=a.room_id,
            room_number=a.room.room_number,
            room_location=a.room.location,
            start_time=as_utc(a.start_time),
            end_time=as_utc(a.end_time),
            status=a.status,
            visit_purpose=a.visit_purpose or "",
            cancel_reason=a.cancel_reason or "",
            visitor_checked_in_at=as_utc(a.visitor_checked_in_at) if a.visitor_checked_in_at else None,
            has_gate_pass=bool(a.gate_pass_token),
            created_at=as_utc(a.created_at),
            updated_at=as_utc(a.updated_at),
        )

    # --- Prisoners ---
    def create_prisoner(self, payload: VisitPrisonerCreate, actor: User) -> Prisoner:
        if self.db.query(Prisoner).filter(Prisoner.prisoner_code == payload.prisoner_code.strip()).first():
            raise HTTPException(status_code=409, detail="Prisoner ID already exists.")
        prison_id = payload.prison_id or self.repo.get_or_create_default_prison().id
        p = Prisoner(
            prisoner_code=payload.prisoner_code.strip(),
            official_ref=payload.prisoner_code.strip(),
            full_name=payload.full_name.strip(),
            photo_url=payload.photo_url,
            age=payload.age,
            gender=payload.gender,
            block_ward=payload.block_ward.strip(),
            cell_number=payload.cell_number.strip(),
            crime_category=payload.crime_category.strip(),
            ipc_sections=payload.ipc_sections.strip(),
            case_number=payload.case_number.strip() or payload.prisoner_code.strip(),
            custody_type=payload.custody_type.strip() or "Under-trial",
            risk_level=payload.risk_level.strip().upper() or "STANDARD",
            admin_notes=payload.admin_notes.strip(),
            prison_id=prison_id,
            created_by_id=actor.id,
            is_active=True,
        )
        self.db.add(p)
        self.db.commit()
        self.db.refresh(p)
        return p

    def update_prisoner(self, prisoner_id: str, payload: VisitPrisonerUpdate) -> Prisoner:
        p = self.repo.get_prisoner(prisoner_id)
        if not p:
            raise HTTPException(status_code=404, detail="Prisoner not found.")
        for field in (
            "full_name",
            "photo_url",
            "age",
            "gender",
            "block_ward",
            "cell_number",
            "crime_category",
            "ipc_sections",
            "case_number",
            "custody_type",
            "risk_level",
            "admin_notes",
            "is_active",
        ):
            val = getattr(payload, field)
            if val is not None:
                setattr(p, field, val.strip() if isinstance(val, str) else val)
        self.db.commit()
        self.db.refresh(p)
        return p

    # --- Visitors ---
    def create_visitor(self, payload: VisitorCreate) -> Visitor:
        if self.db.query(Visitor).filter(Visitor.visitor_code == payload.visitor_code.strip()).first():
            raise HTTPException(status_code=409, detail="Visitor ID already exists.")
        v = Visitor(
            visitor_code=payload.visitor_code.strip(),
            full_name=payload.full_name.strip(),
            phone=payload.phone.strip(),
            relationship_type=payload.relationship_type.strip(),
            id_proof_type=payload.id_proof_type.strip(),
            id_proof_number=payload.id_proof_number.strip(),
            is_active=True,
        )
        self.db.add(v)
        self.db.commit()
        self.db.refresh(v)
        return v

    def update_visitor(self, visitor_id: str, payload: VisitorUpdate) -> Visitor:
        v = self.repo.get_visitor(visitor_id)
        if not v:
            raise HTTPException(status_code=404, detail="Visitor not found.")
        for field in ("full_name", "phone", "relationship_type", "id_proof_type", "id_proof_number", "is_active"):
            val = getattr(payload, field)
            if val is not None:
                setattr(v, field, val.strip() if isinstance(val, str) else val)
        self.db.commit()
        self.db.refresh(v)
        return v

    # --- Constables ---
    def create_constable(self, payload: ConstableCreate) -> ConstableOut:
        if self.db.query(Constable).filter(Constable.constable_code == payload.constable_code.strip()).first():
            raise HTTPException(status_code=409, detail="Constable ID already exists.")
        if self.db.query(Constable).filter(Constable.badge_number == payload.badge_number.strip()).first():
            raise HTTPException(status_code=409, detail="Badge number already exists.")
        email = payload.email.strip().lower()
        if self.db.query(User).filter(User.email == email).first():
            raise HTTPException(status_code=409, detail="Login ID (email) already exists.")

        role = self.db.query(Role).filter(Role.code == "CONSTABLE").first()
        if not role:
            raise HTTPException(status_code=500, detail="CONSTABLE role is not seeded.")

        user = User(
            email=email,
            full_name=payload.full_name.strip(),
            badge_number=payload.badge_number.strip(),
            facility="Karnataka Prisons",
            password_hash=hash_password(payload.password),
            role_id=role.id,
            is_active=True,
        )
        self.db.add(user)
        self.db.flush()

        c = Constable(
            constable_code=payload.constable_code.strip(),
            user_id=user.id,
            full_name=payload.full_name.strip(),
            badge_number=payload.badge_number.strip(),
            phone=payload.phone.strip(),
            is_active=True,
        )
        self.db.add(c)
        self.db.commit()
        self.db.refresh(c)
        return ConstableOut(
            id=c.id,
            constable_code=c.constable_code,
            user_id=c.user_id,
            email=user.email,
            full_name=c.full_name,
            badge_number=c.badge_number,
            phone=c.phone,
            is_active=c.is_active,
            created_at=c.created_at,
        )

    def update_constable(self, constable_id: str, payload: ConstableUpdate) -> ConstableOut:
        c = self.repo.get_constable(constable_id)
        if not c:
            raise HTTPException(status_code=404, detail="Constable not found.")
        if payload.full_name is not None:
            c.full_name = payload.full_name.strip()
            c.user.full_name = c.full_name
        if payload.badge_number is not None:
            c.badge_number = payload.badge_number.strip()
            c.user.badge_number = c.badge_number
        if payload.phone is not None:
            c.phone = payload.phone.strip()
        if payload.password is not None:
            c.user.password_hash = hash_password(payload.password)
        if payload.is_active is not None:
            c.is_active = payload.is_active
            c.user.is_active = payload.is_active
        self.db.commit()
        self.db.refresh(c)
        return ConstableOut(
            id=c.id,
            constable_code=c.constable_code,
            user_id=c.user_id,
            email=c.user.email,
            full_name=c.full_name,
            badge_number=c.badge_number,
            phone=c.phone,
            is_active=c.is_active,
            created_at=c.created_at,
        )

    # --- Duty Shifts ---
    def create_shift(self, payload: DutyShiftCreate) -> DutyShiftOut:
        c = self.repo.get_constable(payload.constable_id)
        if not c or not c.is_active:
            raise HTTPException(status_code=404, detail="Active constable not found.")
        start_utc = as_utc(payload.start_time)
        end_utc = as_utc(payload.end_time)
        if end_utc <= start_utc:
            raise HTTPException(status_code=400, detail="Shift end time must be after start time.")
        s = DutyShift(constable_id=c.id, start_time=start_utc, end_time=end_utc, is_active=True)
        self.db.add(s)
        self.db.commit()
        self.db.refresh(s)
        return DutyShiftOut(
            id=s.id,
            constable_id=s.constable_id,
            constable_name=c.full_name,
            constable_code=c.constable_code,
            start_time=as_utc(s.start_time),
            end_time=as_utc(s.end_time),
            is_active=s.is_active,
            created_at=as_utc(s.created_at),
        )

    def update_shift(self, shift_id: str, payload: DutyShiftUpdate) -> DutyShiftOut:
        s = self.repo.get_shift(shift_id)
        if not s:
            raise HTTPException(status_code=404, detail="Duty shift not found.")
        if payload.start_time is not None:
            s.start_time = as_utc(payload.start_time)
        if payload.end_time is not None:
            s.end_time = as_utc(payload.end_time)
        if as_utc(s.end_time) <= as_utc(s.start_time):
            raise HTTPException(status_code=400, detail="Shift end time must be after start time.")
        if payload.is_active is not None:
            s.is_active = payload.is_active
        self.db.commit()
        self.db.refresh(s)
        return DutyShiftOut(
            id=s.id,
            constable_id=s.constable_id,
            constable_name=s.constable.full_name,
            constable_code=s.constable.constable_code,
            start_time=as_utc(s.start_time),
            end_time=as_utc(s.end_time),
            is_active=s.is_active,
            created_at=as_utc(s.created_at),
        )

    # --- Rooms ---
    def create_room(self, payload: RoomCreate) -> Room:
        if self.db.query(Room).filter(Room.room_number == payload.room_number.strip()).first():
            raise HTTPException(status_code=409, detail="Room number already exists.")
        r = Room(room_number=payload.room_number.strip(), location=payload.location.strip(), is_active=payload.is_active)
        self.db.add(r)
        self.db.commit()
        self.db.refresh(r)
        return r

    def update_room(self, room_id: str, payload: RoomUpdate) -> Room:
        r = self.repo.get_room(room_id)
        if not r:
            raise HTTPException(status_code=404, detail="Room not found.")
        if payload.room_number is not None:
            r.room_number = payload.room_number.strip()
        if payload.location is not None:
            r.location = payload.location.strip()
        if payload.is_active is not None:
            r.is_active = payload.is_active
        self.db.commit()
        self.db.refresh(r)
        return r

    # --- Availability Check ---
    def check_availability(
        self,
        start_time: datetime,
        duration_minutes: int,
        exclude_assignment_id: Optional[str] = None,
    ) -> AvailabilityOut:
        start_utc = as_utc(start_time)
        end_utc = start_utc + timedelta(minutes=duration_minutes)

        all_active_rooms = self.repo.list_rooms(active_only=True)
        all_active_constables = self.repo.list_constables(active_only=True)
        overlapping = self.repo.find_overlapping_assignments(start_utc, end_utc, exclude_assignment_id)

        busy_room_ids = {a.room_id for a in overlapping}
        busy_constable_ids = {a.constable_id for a in overlapping}

        free_rooms = [RoomOut.model_validate(r) for r in all_active_rooms if r.id not in busy_room_ids]
        free_constables: List[ConstableOut] = []
        shift_covered_count = 0

        for c in all_active_constables:
            if self.repo.constable_has_covering_shift(c.id, start_utc, end_utc):
                shift_covered_count += 1
                if c.id not in busy_constable_ids:
                    free_constables.append(
                        ConstableOut(
                            id=c.id,
                            constable_code=c.constable_code,
                            user_id=c.user_id,
                            email=c.user.email,
                            full_name=c.full_name,
                            badge_number=c.badge_number,
                            phone=c.phone,
                            is_active=c.is_active,
                            created_at=c.created_at,
                        )
                    )

        rooms_reason = None
        if not all_active_rooms:
            rooms_reason = "No active meeting rooms exist. Add or activate a room first."
        elif not free_rooms:
            rooms_reason = "All active meeting rooms are already booked during this time slot."

        constables_reason = None
        if not all_active_constables:
            constables_reason = "No active constables exist. Add a constable first."
        elif shift_covered_count == 0:
            constables_reason = "No constable has an active duty shift covering the entire visit window."
        elif not free_constables:
            constables_reason = "All on-shift constables are already assigned to overlapping visits."

        return AvailabilityOut(
            start_time=start_utc,
            end_time=end_utc,
            free_rooms=free_rooms,
            free_constables=free_constables,
            rooms_empty_reason=rooms_reason,
            constables_empty_reason=constables_reason,
        )

    # --- Book Visit (Transactional + Locking + Idempotency) ---
    def create_assignment(
        self, payload: AssignmentCreate, actor: User
    ) -> Tuple[AssignmentOut, Optional[Notification]]:
        existing = self.repo.get_assignment_by_idempotency(payload.idempotency_key)
        if existing:
            return self.serialize_assignment(existing), None

        start_utc = as_utc(payload.start_time)
        end_utc = start_utc + timedelta(minutes=payload.duration_minutes)
        now_utc = datetime.now(timezone.utc)

        if start_utc <= now_utc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot book a visit in the past.",
            )

        self._begin_write_lock()
        try:
            self._lock_booking_resources(
                prisoner_id=payload.prisoner_id,
                constable_id=payload.constable_id,
                room_id=payload.room_id,
            )
            # Re-check idempotency inside lock
            existing = self.repo.get_assignment_by_idempotency(payload.idempotency_key)
            if existing:
                self.db.rollback()
                return self.serialize_assignment(existing), None

            prisoner = self.repo.get_prisoner(payload.prisoner_id)
            if not prisoner or not prisoner.is_active:
                raise HTTPException(status_code=404, detail="Active prisoner not found.")

            visitor = self.repo.get_visitor(payload.visitor_id)
            if not visitor or not visitor.is_active:
                raise HTTPException(status_code=404, detail="Active visitor not found.")

            quota = evaluate_visit_quota(self.db, prisoner, visitor, start_utc)
            if not quota["allowed"]:
                raise HTTPException(status_code=409, detail=quota["reason"])

            constable = self.repo.get_constable(payload.constable_id)
            if not constable or not constable.is_active:
                raise HTTPException(status_code=404, detail="Active constable not found.")

            room = self.repo.get_room(payload.room_id)
            if not room or not room.is_active:
                raise HTTPException(status_code=404, detail="Active meeting room not found.")

            if not self.repo.constable_has_covering_shift(constable.id, start_utc, end_utc):
                raise HTTPException(
                    status_code=409,
                    detail="Selected constable does not have a duty shift covering the full visit duration.",
                )

            if self.repo.has_prisoner_overlap(prisoner.id, start_utc, end_utc):
                raise HTTPException(
                    status_code=409,
                    detail="Prisoner already has an overlapping visit assignment during this time.",
                )
            if self.repo.has_constable_overlap(constable.id, start_utc, end_utc):
                raise HTTPException(
                    status_code=409,
                    detail="Constable already has an overlapping assignment during this time.",
                )
            if self.repo.has_room_overlap(room.id, start_utc, end_utc):
                raise HTTPException(
                    status_code=409,
                    detail="Meeting room is already booked during this time.",
                )

            purpose_text = (payload.visit_purpose or "").strip()
            assignment = Assignment(
                assignment_code=_short_code("ASN"),
                prisoner_id=prisoner.id,
                visitor_id=visitor.id,
                constable_id=constable.id,
                room_id=room.id,
                start_time=start_utc,
                end_time=end_utc,
                status="ASSIGNED",
                visit_purpose=purpose_text,
                idempotency_key=payload.idempotency_key,
                created_by_id=actor.id,
            )
            self.db.add(assignment)
            self.db.flush()

            self.db.add(
                AssignmentHistory(
                    assignment_id=assignment.id,
                    actor_id=actor.id,
                    actor_name=actor.full_name,
                    actor_role=actor.role.code if actor.role else "SUPER_ADMIN",
                    action="CREATED",
                    old_value={},
                    new_value={
                        "status": "ASSIGNED",
                        "constable_id": constable.id,
                        "room_id": room.id,
                        "visit_purpose": purpose_text,
                        "start_time": start_utc.isoformat(),
                        "end_time": end_utc.isoformat(),
                    },
                    reason=purpose_text or "Visit allotted by Super Admin",
                )
            )

            purpose_suffix = f" Purpose: {purpose_text}." if purpose_text else ""
            notif = Notification(
                user_id=constable.user_id,
                assignment_id=assignment.id,
                title=f"New Visit Assignment {assignment.assignment_code}",
                message=(
                    f"Escort {prisoner.full_name} ({prisoner.prisoner_code}, {prisoner.block_ward or '-'} / "
                    f"{prisoner.cell_number or '-'}) to Room {room.room_number} for visitor {visitor.full_name} "
                    f"at {format_ist(start_utc)}.{purpose_suffix}"
                ),
            )
            self.db.add(notif)
            self.db.commit()
            self.db.refresh(assignment)
            self.db.refresh(notif)
            return self.serialize_assignment(assignment), notif
        except IntegrityError:
            self.db.rollback()
            existing = self.repo.get_assignment_by_idempotency(payload.idempotency_key)
            if existing:
                return self.serialize_assignment(existing), None
            raise HTTPException(status_code=409, detail="Concurrent booking conflict detected.")
        except HTTPException:
            self.db.rollback()
            raise
        except Exception:
            self.db.rollback()
            raise

    # --- Constable Lifecycle Transition ---
    def transition_assignment(
        self, assignment_id: str, next_status: str, actor: User
    ) -> AssignmentOut:
        a = self.repo.get_assignment(assignment_id)
        if not a:
            raise HTTPException(status_code=404, detail="Assignment not found.")

        constable = self.repo.get_constable_by_user(actor.id)
        if not constable or a.constable_id != constable.id:
            raise HTTPException(
                status_code=403,
                detail="Only the assigned constable can update this assignment.",
            )

        if a.status in FINAL_STATUSES:
            raise HTTPException(
                status_code=400,
                detail=f"Assignment is already {a.status} and cannot be modified.",
            )

        expected_next = VALID_TRANSITIONS.get(a.status)
        if next_status != expected_next:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid status transition from {a.status} to {next_status}. Expected {expected_next}.",
            )

        old_status = a.status
        a.status = next_status
        self.db.add(
            AssignmentHistory(
                assignment_id=a.id,
                actor_id=actor.id,
                actor_name=actor.full_name,
                actor_role=actor.role.code if actor.role else "CONSTABLE",
                action=f"STATUS_{next_status}",
                old_value={"status": old_status},
                new_value={"status": next_status},
                reason=f"Updated by assigned constable {constable.full_name}",
            )
        )
        self.db.commit()
        self.db.refresh(a)
        return self.serialize_assignment(a)

    # --- Super Admin Cancel ---
    def cancel_assignment(self, assignment_id: str, reason: str, actor: User) -> Tuple[AssignmentOut, Notification]:
        a = self.repo.get_assignment(assignment_id)
        if not a:
            raise HTTPException(status_code=404, detail="Assignment not found.")
        if a.status in FINAL_STATUSES:
            raise HTTPException(status_code=400, detail=f"Cannot cancel an assignment that is already {a.status}.")

        old_status = a.status
        a.status = "CANCELLED"
        a.cancel_reason = reason.strip()
        self.db.add(
            AssignmentHistory(
                assignment_id=a.id,
                actor_id=actor.id,
                actor_name=actor.full_name,
                actor_role=actor.role.code if actor.role else "SUPER_ADMIN",
                action="CANCELLED",
                old_value={"status": old_status},
                new_value={"status": "CANCELLED"},
                reason=reason.strip(),
            )
        )
        notif = Notification(
            user_id=a.constable.user_id,
            assignment_id=a.id,
            title=f"Assignment Cancelled {a.assignment_code}",
            message=f"Visit for {a.prisoner.full_name} in Room {a.room.room_number} was cancelled. Reason: {reason.strip()}",
        )
        self.db.add(notif)
        self.db.commit()
        self.db.refresh(a)
        self.db.refresh(notif)
        return self.serialize_assignment(a), notif

    # --- Super Admin Reassign ---
    def reassign_assignment(
        self,
        assignment_id: str,
        new_constable_id: Optional[str],
        new_room_id: Optional[str],
        reason: str,
        actor: User,
    ) -> Tuple[AssignmentOut, List[Notification]]:
        if not new_constable_id and not new_room_id:
            raise HTTPException(status_code=400, detail="Provide a new constable or a new room to reassign.")

        self._begin_write_lock()
        try:
            a = self.repo.get_assignment(assignment_id)
            if not a:
                raise HTTPException(status_code=404, detail="Assignment not found.")
            self._lock_booking_resources(
                prisoner_id=a.prisoner_id,
                constable_id=new_constable_id or a.constable_id,
                room_id=new_room_id or a.room_id,
            )
            if a.status not in REASSIGNABLE_STATUSES:
                raise HTTPException(
                    status_code=400,
                    detail=f"Reassignment is allowed only while ASSIGNED or ACKNOWLEDGED (current: {a.status}).",
                )

            old_constable = a.constable
            old_room = a.room
            old_status = a.status
            start_utc = as_utc(a.start_time)
            end_utc = as_utc(a.end_time)

            target_constable = old_constable
            if new_constable_id and new_constable_id != old_constable.id:
                target_constable = self.repo.get_constable(new_constable_id)
                if not target_constable or not target_constable.is_active:
                    raise HTTPException(status_code=404, detail="Target active constable not found.")
                if not self.repo.constable_has_covering_shift(target_constable.id, start_utc, end_utc):
                    raise HTTPException(
                        status_code=409,
                        detail="New constable does not have an active duty shift covering this visit.",
                    )
                if self.repo.has_constable_overlap(target_constable.id, start_utc, end_utc, exclude_id=a.id):
                    raise HTTPException(
                        status_code=409,
                        detail="New constable already has an overlapping assignment during this time.",
                    )

            target_room = old_room
            if new_room_id and new_room_id != old_room.id:
                target_room = self.repo.get_room(new_room_id)
                if not target_room or not target_room.is_active:
                    raise HTTPException(status_code=404, detail="Target active room not found.")
                if self.repo.has_room_overlap(target_room.id, start_utc, end_utc, exclude_id=a.id):
                    raise HTTPException(
                        status_code=409,
                        detail="New meeting room is already booked during this time.",
                    )

            a.constable_id = target_constable.id
            a.room_id = target_room.id
            a.status = "ASSIGNED"

            self.db.add(
                AssignmentHistory(
                    assignment_id=a.id,
                    actor_id=actor.id,
                    actor_name=actor.full_name,
                    actor_role=actor.role.code if actor.role else "SUPER_ADMIN",
                    action="REASSIGNED",
                    old_value={
                        "constable_id": old_constable.id,
                        "constable_name": old_constable.full_name,
                        "room_id": old_room.id,
                        "room_number": old_room.room_number,
                        "status": old_status,
                    },
                    new_value={
                        "constable_id": target_constable.id,
                        "constable_name": target_constable.full_name,
                        "room_id": target_room.id,
                        "room_number": target_room.room_number,
                        "status": "ASSIGNED",
                    },
                    reason=reason.strip(),
                )
            )

            notifications: List[Notification] = []
            if target_constable.id != old_constable.id:
                n_old = Notification(
                    user_id=old_constable.user_id,
                    assignment_id=a.id,
                    title=f"Assignment Reassigned {a.assignment_code}",
                    message=f"You have been relieved from visit {a.assignment_code} ({a.prisoner.full_name}). Reason: {reason.strip()}",
                )
                n_new = Notification(
                    user_id=target_constable.user_id,
                    assignment_id=a.id,
                    title=f"New Reassigned Visit {a.assignment_code}",
                    message=(
                        f"Escort {a.prisoner.full_name} ({a.prisoner.prisoner_code}) to Room {target_room.room_number} "
                        f"at {format_ist(start_utc)}. Reason: {reason.strip()}"
                    ),
                )
                self.db.add_all([n_old, n_new])
                notifications.extend([n_old, n_new])
            else:
                n_same = Notification(
                    user_id=target_constable.user_id,
                    assignment_id=a.id,
                    title=f"Assignment Updated {a.assignment_code}",
                    message=(
                        f"Room changed to {target_room.room_number} for {a.prisoner.full_name} at {format_ist(start_utc)}. "
                        f"Please re-acknowledge. Reason: {reason.strip()}"
                    ),
                )
                self.db.add(n_same)
                notifications.append(n_same)

            self.db.commit()
            self.db.refresh(a)
            for n in notifications:
                self.db.refresh(n)
            return self.serialize_assignment(a), notifications
        except HTTPException:
            self.db.rollback()
            raise
        except Exception:
            self.db.rollback()
            raise
