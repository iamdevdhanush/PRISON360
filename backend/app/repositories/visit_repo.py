"""Repository layer for Prison Visit & Constable Allotment (dialect-agnostic SQLAlchemy)."""

from __future__ import annotations

from datetime import datetime
from typing import List, Optional

from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app.models.entities import (
    Assignment,
    AssignmentHistory,
    Constable,
    DutyShift,
    Notification,
    Prison,
    Prisoner,
    Room,
    User,
    Visitor,
)

ACTIVE_ASSIGNMENT_STATUSES = ("ASSIGNED", "ACKNOWLEDGED", "ARRIVED_AT_ROOM")


class VisitRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    # --- Default Prison helper ---
    def get_or_create_default_prison(self) -> Prison:
        prison = self.db.query(Prison).filter(Prison.is_active == True).first()  # noqa: E712
        if prison:
            return prison
        prison = Prison(
            code="KPR-DEFAULT",
            name="Central Prison Facility",
            location="Karnataka",
            is_active=True,
        )
        self.db.add(prison)
        self.db.flush()
        return prison

    # --- Prisoners ---
    def list_prisoners(self, search: Optional[str] = None, active_only: bool = False) -> List[Prisoner]:
        q = self.db.query(Prisoner)
        if active_only:
            q = q.filter(Prisoner.is_active == True)  # noqa: E712
        if search:
            term = f"%{search.strip()}%"
            q = q.filter(
                or_(
                    Prisoner.prisoner_code.ilike(term),
                    Prisoner.full_name.ilike(term),
                    Prisoner.block_ward.ilike(term),
                    Prisoner.cell_number.ilike(term),
                )
            )
        return q.order_by(Prisoner.created_at.desc()).all()

    def get_prisoner(self, prisoner_id: str) -> Optional[Prisoner]:
        return self.db.query(Prisoner).filter(Prisoner.id == prisoner_id).first()

    # --- Visitors ---
    def list_visitors(self, search: Optional[str] = None, active_only: bool = False) -> List[Visitor]:
        q = self.db.query(Visitor)
        if active_only:
            q = q.filter(Visitor.is_active == True)  # noqa: E712
        if search:
            term = f"%{search.strip()}%"
            q = q.filter(
                or_(
                    Visitor.visitor_code.ilike(term),
                    Visitor.full_name.ilike(term),
                    Visitor.phone.ilike(term),
                    Visitor.id_proof_number.ilike(term),
                )
            )
        return q.order_by(Visitor.created_at.desc()).all()

    def get_visitor(self, visitor_id: str) -> Optional[Visitor]:
        return self.db.query(Visitor).filter(Visitor.id == visitor_id).first()

    # --- Constables ---
    def list_constables(self, search: Optional[str] = None, active_only: bool = False) -> List[Constable]:
        q = self.db.query(Constable)
        if active_only:
            q = q.filter(Constable.is_active == True)  # noqa: E712
        if search:
            term = f"%{search.strip()}%"
            q = q.filter(
                or_(
                    Constable.constable_code.ilike(term),
                    Constable.full_name.ilike(term),
                    Constable.badge_number.ilike(term),
                    Constable.phone.ilike(term),
                )
            )
        return q.order_by(Constable.created_at.desc()).all()

    def get_constable(self, constable_id: str) -> Optional[Constable]:
        return self.db.query(Constable).filter(Constable.id == constable_id).first()

    def get_constable_by_user(self, user_id: str) -> Optional[Constable]:
        return self.db.query(Constable).filter(Constable.user_id == user_id).first()

    # --- Duty Shifts ---
    def list_shifts(self, constable_id: Optional[str] = None, active_only: bool = False) -> List[DutyShift]:
        q = self.db.query(DutyShift)
        if constable_id:
            q = q.filter(DutyShift.constable_id == constable_id)
        if active_only:
            q = q.filter(DutyShift.is_active == True)  # noqa: E712
        return q.order_by(DutyShift.start_time.asc()).all()

    def get_shift(self, shift_id: str) -> Optional[DutyShift]:
        return self.db.query(DutyShift).filter(DutyShift.id == shift_id).first()

    def constable_has_covering_shift(self, constable_id: str, start_time: datetime, end_time: datetime) -> bool:
        return (
            self.db.query(DutyShift.id)
            .filter(
                DutyShift.constable_id == constable_id,
                DutyShift.is_active == True,  # noqa: E712
                DutyShift.start_time <= start_time,
                DutyShift.end_time >= end_time,
            )
            .first()
            is not None
        )

    # --- Rooms ---
    def list_rooms(self, search: Optional[str] = None, active_only: bool = False) -> List[Room]:
        q = self.db.query(Room)
        if active_only:
            q = q.filter(Room.is_active == True)  # noqa: E712
        if search:
            term = f"%{search.strip()}%"
            q = q.filter(or_(Room.room_number.ilike(term), Room.location.ilike(term)))
        return q.order_by(Room.room_number.asc()).all()

    def get_room(self, room_id: str) -> Optional[Room]:
        return self.db.query(Room).filter(Room.id == room_id).first()

    # --- Assignments & Overlap Queries ---
    def get_assignment(self, assignment_id: str) -> Optional[Assignment]:
        return self.db.query(Assignment).filter(Assignment.id == assignment_id).first()

    def get_assignment_by_code(self, code: str) -> Optional[Assignment]:
        return self.db.query(Assignment).filter(Assignment.assignment_code == code).first()

    def get_assignment_by_idempotency(self, key: str) -> Optional[Assignment]:
        return self.db.query(Assignment).filter(Assignment.idempotency_key == key).first()

    def find_overlapping_assignments(
        self,
        start_time: datetime,
        end_time: datetime,
        exclude_assignment_id: Optional[str] = None,
    ) -> List[Assignment]:
        q = self.db.query(Assignment).filter(
            Assignment.status.in_(ACTIVE_ASSIGNMENT_STATUSES),
            Assignment.start_time < end_time,
            Assignment.end_time > start_time,
        )
        if exclude_assignment_id:
            q = q.filter(Assignment.id != exclude_assignment_id)
        return q.all()

    def has_prisoner_overlap(
        self, prisoner_id: str, start_time: datetime, end_time: datetime, exclude_id: Optional[str] = None
    ) -> bool:
        q = self.db.query(Assignment.id).filter(
            Assignment.prisoner_id == prisoner_id,
            Assignment.status.in_(ACTIVE_ASSIGNMENT_STATUSES),
            Assignment.start_time < end_time,
            Assignment.end_time > start_time,
        )
        if exclude_id:
            q = q.filter(Assignment.id != exclude_id)
        return q.first() is not None

    def has_constable_overlap(
        self, constable_id: str, start_time: datetime, end_time: datetime, exclude_id: Optional[str] = None
    ) -> bool:
        q = self.db.query(Assignment.id).filter(
            Assignment.constable_id == constable_id,
            Assignment.status.in_(ACTIVE_ASSIGNMENT_STATUSES),
            Assignment.start_time < end_time,
            Assignment.end_time > start_time,
        )
        if exclude_id:
            q = q.filter(Assignment.id != exclude_id)
        return q.first() is not None

    def has_room_overlap(
        self, room_id: str, start_time: datetime, end_time: datetime, exclude_id: Optional[str] = None
    ) -> bool:
        q = self.db.query(Assignment.id).filter(
            Assignment.room_id == room_id,
            Assignment.status.in_(ACTIVE_ASSIGNMENT_STATUSES),
            Assignment.start_time < end_time,
            Assignment.end_time > start_time,
        )
        if exclude_id:
            q = q.filter(Assignment.id != exclude_id)
        return q.first() is not None

    def list_assignments(
        self,
        day_start_utc: Optional[datetime] = None,
        day_end_utc: Optional[datetime] = None,
        status_filter: Optional[str] = None,
        constable_id: Optional[str] = None,
        room_id: Optional[str] = None,
    ) -> List[Assignment]:
        q = self.db.query(Assignment)
        if day_start_utc and day_end_utc:
            q = q.filter(and_(Assignment.start_time >= day_start_utc, Assignment.start_time < day_end_utc))
        if status_filter:
            q = q.filter(Assignment.status == status_filter)
        if constable_id:
            q = q.filter(Assignment.constable_id == constable_id)
        if room_id:
            q = q.filter(Assignment.room_id == room_id)
        return q.order_by(Assignment.start_time.asc()).all()

    def list_history(self, assignment_id: str) -> List[AssignmentHistory]:
        return (
            self.db.query(AssignmentHistory)
            .filter(AssignmentHistory.assignment_id == assignment_id)
            .order_by(AssignmentHistory.created_at.asc())
            .all()
        )

    # --- Notifications ---
    def list_notifications(self, user_id: str) -> List[Notification]:
        return (
            self.db.query(Notification)
            .filter(Notification.user_id == user_id)
            .order_by(Notification.created_at.desc())
            .limit(100)
            .all()
        )

    def get_notification(self, notification_id: str, user_id: str) -> Optional[Notification]:
        return (
            self.db.query(Notification)
            .filter(Notification.id == notification_id, Notification.user_id == user_id)
            .first()
        )
