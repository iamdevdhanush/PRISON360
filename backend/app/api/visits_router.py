"""API routes for Prison Visit & Constable Allotment."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from typing import List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import decode_access_token, get_current_user, require_roles
from app.models.entities import Constable, DutyShift, Notification, User
from app.repositories.visit_repo import VisitRepository
from app.schemas.visits import (
    AssignmentCancelRequest,
    AssignmentCreate,
    AssignmentHistoryOut,
    AssignmentOut,
    AssignmentReassignRequest,
    AvailabilityOut,
    BroadcastNotificationOut,
    BroadcastNotificationRequest,
    BroadcastRecipientOut,
    ConstableCreate,
    ConstableOut,
    ConstableUpdate,
    DutyShiftCreate,
    DutyShiftOut,
    DutyShiftUpdate,
    NotificationOut,
    RoomCreate,
    RoomOut,
    RoomUpdate,
    VisitPrisonerCreate,
    VisitPrisonerOut,
    VisitPrisonerUpdate,
    VisitorCreate,
    VisitorOut,
    VisitorUpdate,
)
from app.services.call_hub import booth_hub, call_hub
from app.services.visit_hub import visit_notification_hub
from app.services.visit_service import VisitService, as_utc

visits_router = APIRouter(tags=["Visit & Constable Allotment"])
visits_ws_router = APIRouter(tags=["Visit Notifications WS"])

IST = ZoneInfo("Asia/Kolkata")
ADMIN_ROLES = ["SUPER_ADMIN", "ADMIN"]


def _push_notification_payload(notif: Notification) -> dict:
    return {
        "type": "notification",
        "notification": {
            "id": notif.id,
            "user_id": notif.user_id,
            "assignment_id": notif.assignment_id,
            "title": notif.title,
            "message": notif.message,
            "is_read": notif.is_read,
            "created_at": as_utc(notif.created_at).isoformat(),
        },
    }


# ==============================================================================
# RECORDS MANAGEMENT (SUPER_ADMIN ONLY)
# ==============================================================================
@visits_router.get("/visit-prisoners", response_model=List[VisitPrisonerOut])
def list_visit_prisoners(
    search: Optional[str] = None,
    active_only: bool = False,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return [VisitPrisonerOut.model_validate(p) for p in VisitRepository(db).list_prisoners(search, active_only)]


@visits_router.post("/visit-prisoners/load-showcase")
def load_showcase_prisoners_for_visits(
    admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    """Idempotently populate 10 sample prisoners & criminal details (for fresh/new laptop databases)."""
    from app.services.visitor_history_demo import seed_prisoners_showcase

    return seed_prisoners_showcase(db, actor=admin)


@visits_router.get("/visit-prisoners/by-code/{prisoner_code}")
def lookup_visit_prisoner_by_id(
    prisoner_code: str,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    """Fetch complete structured criminal & cell profile by exact Unique Prisoner ID (avoids duplicate-name confusion)."""
    from sqlalchemy import func, or_
    from app.models.entities import Assignment, Prisoner

    needle = prisoner_code.strip()
    if not needle:
        raise HTTPException(status_code=400, detail="Prisoner ID is required.")
    p = (
        db.query(Prisoner)
        .filter(
            or_(
                func.lower(Prisoner.prisoner_code) == needle.lower(),
                func.lower(Prisoner.official_ref) == needle.lower(),
                func.lower(Prisoner.case_number) == needle.lower(),
            )
        )
        .first()
    )
    if not p:
        raise HTTPException(status_code=404, detail=f"No prisoner found with ID '{prisoner_code}'.")

    visit_count = (
        db.query(Assignment)
        .filter(Assignment.prisoner_id == p.id, Assignment.status != "CANCELLED")
        .count()
    )
    out = VisitPrisonerOut.model_validate(p).model_dump(mode="json")
    out["visit_count"] = visit_count
    return out


@visits_router.post("/visit-prisoners", response_model=VisitPrisonerOut, status_code=status.HTTP_201_CREATED)
def create_visit_prisoner(
    payload: VisitPrisonerCreate,
    admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitPrisonerOut.model_validate(VisitService(db).create_prisoner(payload, admin))


@visits_router.patch("/visit-prisoners/{prisoner_id}", response_model=VisitPrisonerOut)
def update_visit_prisoner(
    prisoner_id: str,
    payload: VisitPrisonerUpdate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitPrisonerOut.model_validate(VisitService(db).update_prisoner(prisoner_id, payload))


@visits_router.get("/visitors", response_model=List[VisitorOut])
def list_visitors(
    search: Optional[str] = None,
    active_only: bool = False,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return [VisitorOut.model_validate(v) for v in VisitRepository(db).list_visitors(search, active_only)]


@visits_router.post("/visitors", response_model=VisitorOut, status_code=status.HTTP_201_CREATED)
def create_visitor(
    payload: VisitorCreate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitorOut.model_validate(VisitService(db).create_visitor(payload))


@visits_router.patch("/visitors/{visitor_id}", response_model=VisitorOut)
def update_visitor(
    visitor_id: str,
    payload: VisitorUpdate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitorOut.model_validate(VisitService(db).update_visitor(visitor_id, payload))


@visits_router.get("/constables", response_model=List[ConstableOut])
def list_constables(
    search: Optional[str] = None,
    active_only: bool = False,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    rows = VisitRepository(db).list_constables(search, active_only)
    return [
        ConstableOut(
            id=c.id,
            constable_code=c.constable_code,
            user_id=c.user_id,
            email=c.user.email if c.user else "",
            full_name=c.full_name,
            badge_number=c.badge_number,
            phone=c.phone,
            is_active=c.is_active,
            created_at=c.created_at,
        )
        for c in rows
    ]


@visits_router.post("/constables", response_model=ConstableOut, status_code=status.HTTP_201_CREATED)
def create_constable(
    payload: ConstableCreate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitService(db).create_constable(payload)


@visits_router.patch("/constables/{constable_id}", response_model=ConstableOut)
def update_constable(
    constable_id: str,
    payload: ConstableUpdate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitService(db).update_constable(constable_id, payload)


@visits_router.get("/duty-shifts", response_model=List[DutyShiftOut])
def list_duty_shifts(
    constable_id: Optional[str] = None,
    active_only: bool = False,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    rows = VisitRepository(db).list_shifts(constable_id, active_only)
    return [
        DutyShiftOut(
            id=s.id,
            constable_id=s.constable_id,
            constable_name=s.constable.full_name if s.constable else "",
            constable_code=s.constable.constable_code if s.constable else "",
            start_time=as_utc(s.start_time),
            end_time=as_utc(s.end_time),
            is_active=s.is_active,
            created_at=as_utc(s.created_at),
        )
        for s in rows
    ]


@visits_router.post("/duty-shifts", response_model=DutyShiftOut, status_code=status.HTTP_201_CREATED)
def create_duty_shift(
    payload: DutyShiftCreate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitService(db).create_shift(payload)


@visits_router.patch("/duty-shifts/{shift_id}", response_model=DutyShiftOut)
def update_duty_shift(
    shift_id: str,
    payload: DutyShiftUpdate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitService(db).update_shift(shift_id, payload)


@visits_router.get("/rooms", response_model=List[RoomOut])
def list_rooms(
    search: Optional[str] = None,
    active_only: bool = False,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return [RoomOut.model_validate(r) for r in VisitRepository(db).list_rooms(search, active_only)]


@visits_router.post("/rooms", response_model=RoomOut, status_code=status.HTTP_201_CREATED)
def create_room(
    payload: RoomCreate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return RoomOut.model_validate(VisitService(db).create_room(payload))


@visits_router.patch("/rooms/{room_id}", response_model=RoomOut)
def update_room(
    room_id: str,
    payload: RoomUpdate,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return RoomOut.model_validate(VisitService(db).update_room(room_id, payload))


# ==============================================================================
# AVAILABILITY & ALLOTMENT (SUPER_ADMIN ONLY)
# ==============================================================================
@visits_router.get("/assignments/availability", response_model=AvailabilityOut)
def get_availability(
    start_time: datetime,
    duration_minutes: int = Query(default=30, ge=5, le=240),
    exclude_assignment_id: Optional[str] = None,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return VisitService(db).check_availability(start_time, duration_minutes, exclude_assignment_id)


@visits_router.get("/assignments/auto-recommend")
def auto_recommend_assignment(
    start_time: datetime,
    duration_minutes: int = Query(default=30, ge=5, le=240),
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    """Fair workload-balancing Auto-Allot: picks least-burdened free on-shift constable + first free room."""
    from app.models.entities import Assignment

    avail = VisitService(db).check_availability(start_time, duration_minutes)
    ist_day = as_utc(start_time).astimezone(IST).date()
    day_start_utc = datetime.combine(ist_day, time.min, tzinfo=IST).astimezone(timezone.utc)
    day_end_utc = (datetime.combine(ist_day, time.min, tzinfo=IST) + timedelta(days=1)).astimezone(timezone.utc)

    # Count today's non-cancelled assignments per constable for fair load balancing
    today_rows = (
        db.query(Assignment.constable_id)
        .filter(
            Assignment.start_time >= day_start_utc,
            Assignment.start_time < day_end_utc,
            Assignment.status != "CANCELLED",
        )
        .all()
    )
    load_map: dict[str, int] = {}
    for (cid,) in today_rows:
        load_map[cid] = load_map.get(cid, 0) + 1

    rec_room = avail.free_rooms[0] if avail.free_rooms else None
    rec_constable = None
    constable_load = 0
    if avail.free_constables:
        ordered = sorted(
            avail.free_constables,
            key=lambda c: (load_map.get(c.id, 0), c.constable_code),
        )
        rec_constable = ordered[0]
        constable_load = load_map.get(rec_constable.id, 0)

    reason = None
    if rec_room and rec_constable:
        reason = (
            f"Auto-selected least-burdened on-shift constable ({rec_constable.constable_code} "
            f"{rec_constable.full_name}, {constable_load} escort(s) today) and Room {rec_room.room_number}."
        )
    elif not rec_room:
        reason = avail.rooms_empty_reason or "No free meeting rooms available."
    else:
        reason = avail.constables_empty_reason or "No free on-shift constables available."

    return {
        "recommended_room": rec_room.model_dump() if rec_room else None,
        "recommended_constable": rec_constable.model_dump() if rec_constable else None,
        "constable_load_today": constable_load,
        "free_rooms_count": len(avail.free_rooms),
        "free_constables_count": len(avail.free_constables),
        "reason": reason,
    }


@visits_router.post("/assignments", response_model=AssignmentOut, status_code=status.HTTP_201_CREATED)
async def create_assignment(
    payload: AssignmentCreate,
    admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    assignment_out, notif = VisitService(db).create_assignment(payload, admin)
    if notif:
        await visit_notification_hub.send_to_user(notif.user_id, _push_notification_payload(notif))
    await booth_hub.broadcast_refresh(assignment_out.room_number, reason="visit_booked")
    return assignment_out


@visits_router.get("/assignments", response_model=List[AssignmentOut])
def list_assignments(
    date_ist: Optional[str] = Query(default=None, alias="date", description="YYYY-MM-DD in Asia/Kolkata"),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    constable_id: Optional[str] = None,
    room_id: Optional[str] = None,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    day_start_utc = None
    day_end_utc = None
    if date_ist:
        try:
            d = date.fromisoformat(date_ist)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid date format. Use YYYY-MM-DD.") from exc
        ist_start = datetime.combine(d, time.min, tzinfo=IST)
        ist_end = ist_start + timedelta(days=1)
        day_start_utc = ist_start.astimezone(timezone.utc)
        day_end_utc = ist_end.astimezone(timezone.utc)

    rows = VisitRepository(db).list_assignments(day_start_utc, day_end_utc, status_filter, constable_id, room_id)
    svc = VisitService(db)
    return [svc.serialize_assignment(a) for a in rows]


@visits_router.get("/assignments/{assignment_id}/history", response_model=List[AssignmentHistoryOut])
def get_assignment_history(
    assignment_id: str,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    return [AssignmentHistoryOut.model_validate(h) for h in VisitRepository(db).list_history(assignment_id)]


@visits_router.post("/assignments/{assignment_id}/cancel", response_model=AssignmentOut)
async def cancel_assignment(
    assignment_id: str,
    payload: AssignmentCancelRequest,
    admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    assignment_out, notif = VisitService(db).cancel_assignment(assignment_id, payload.reason, admin)
    await visit_notification_hub.send_to_user(notif.user_id, _push_notification_payload(notif))
    await booth_hub.broadcast_refresh(assignment_out.room_number, reason="visit_cancelled")
    return assignment_out


@visits_router.post("/assignments/{assignment_id}/reassign", response_model=AssignmentOut)
async def reassign_assignment(
    assignment_id: str,
    payload: AssignmentReassignRequest,
    admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    assignment_out, notifs = VisitService(db).reassign_assignment(
        assignment_id, payload.constable_id, payload.room_id, payload.reason, admin
    )
    for n in notifs:
        await visit_notification_hub.send_to_user(n.user_id, _push_notification_payload(n))
    await call_hub.broadcast_all(
        assignment_out.id,
        {
            "type": "call.reassigned",
            "assignment_code": assignment_out.assignment_code,
            "room_number": assignment_out.room_number,
            "room_location": assignment_out.room_location,
            "constable_name": assignment_out.constable_name,
            "constable_badge": assignment_out.constable_badge,
            "message": f"Updated: Room {assignment_out.room_number} ({assignment_out.room_location}), Constable {assignment_out.constable_name}. Reason: {payload.reason}",
        },
    )
    await booth_hub.broadcast_refresh(assignment_out.room_number, reason="visit_reassigned")
    return assignment_out


# ==============================================================================
# CONSTABLE DASHBOARD ENDPOINTS (CONSTABLE ROLE, OWN ASSIGNMENTS ONLY)
# ==============================================================================
@visits_router.get("/constable/assignments", response_model=List[AssignmentOut])
def list_my_assignments(
    current_user: User = Depends(require_roles(["CONSTABLE"])),
    db: Session = Depends(get_db),
):
    repo = VisitRepository(db)
    constable = repo.get_constable_by_user(current_user.id)
    if not constable:
        return []
    rows = repo.list_assignments(constable_id=constable.id)
    svc = VisitService(db)
    return [svc.serialize_assignment(a) for a in rows]


@visits_router.post("/constable/assignments/{assignment_id}/acknowledge", response_model=AssignmentOut)
async def acknowledge_assignment(
    assignment_id: str,
    current_user: User = Depends(require_roles(["CONSTABLE"])),
    db: Session = Depends(get_db),
):
    out = VisitService(db).transition_assignment(assignment_id, "ACKNOWLEDGED", current_user)
    await booth_hub.broadcast_refresh(out.room_number, reason="constable_acknowledged")
    return out


@visits_router.post("/constable/assignments/{assignment_id}/arrive", response_model=AssignmentOut)
async def arrive_at_room(
    assignment_id: str,
    current_user: User = Depends(require_roles(["CONSTABLE"])),
    db: Session = Depends(get_db),
):
    out = VisitService(db).transition_assignment(assignment_id, "ARRIVED_AT_ROOM", current_user)
    await booth_hub.broadcast_refresh(out.room_number, reason="constable_arrived")
    return out


@visits_router.post("/constable/assignments/{assignment_id}/complete", response_model=AssignmentOut)
async def complete_assignment(
    assignment_id: str,
    current_user: User = Depends(require_roles(["CONSTABLE"])),
    db: Session = Depends(get_db),
):
    out = VisitService(db).transition_assignment(assignment_id, "COMPLETED", current_user)
    await booth_hub.broadcast_refresh(out.room_number, reason="visit_completed")
    return out


@visits_router.post("/constable/emergency")
async def trigger_constable_emergency(
    payload: dict = {},
    current_user: User = Depends(require_roles(["CONSTABLE"])),
    db: Session = Depends(get_db),
):
    """1-tap emergency escalation from a constable to all active Super Admins / Admins."""
    from app.models.entities import Role

    repo = VisitRepository(db)
    constable = repo.get_constable_by_user(current_user.id)
    badge = constable.badge_number if constable else (current_user.badge_number or "CONSTABLE")
    assignment_id = payload.get("assignment_id") if isinstance(payload, dict) else None
    note = str(payload.get("note") or "").strip()[:300] if isinstance(payload, dict) else ""

    location_bits: List[str] = []
    if assignment_id:
        a = repo.get_assignment(str(assignment_id))
        if a and constable and a.constable_id == constable.id:
            location_bits.append(f"Assignment {a.assignment_code}")
            if a.room:
                location_bits.append(f"Room {a.room.room_number}")
            if a.prisoner:
                location_bits.append(f"Prisoner {a.prisoner.prisoner_code} ({a.prisoner.full_name})")

    loc_str = " · ".join(location_bits) if location_bits else "Active duty area"
    title = f"EMERGENCY ESCALATION — {current_user.full_name} ({badge})"
    message = f"{loc_str}." + (f" Note: {note}" if note else " Immediate supervisor assistance requested.")

    admin_users = (
        db.query(User)
        .join(Role, User.role_id == Role.id)
        .filter(User.is_active == True, Role.code.in_(ADMIN_ROLES))  # noqa: E712
        .all()
    )
    created: List[Notification] = []
    for admin in admin_users:
        n = Notification(
            user_id=admin.id,
            assignment_id=assignment_id if location_bits else None,
            title=title,
            message=message,
        )
        db.add(n)
        created.append(n)
    db.commit()
    for n in created:
        db.refresh(n)
        await visit_notification_hub.send_to_user(n.user_id, _push_notification_payload(n))
    return {"status": "ESCALATED", "notified_admins": len(created), "message": message}


# ==============================================================================
# NOTIFICATIONS (REST + WEBSOCKET)
# ==============================================================================
@visits_router.get("/notifications", response_model=List[NotificationOut])
def list_my_notifications(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return [NotificationOut.model_validate(n) for n in VisitRepository(db).list_notifications(current_user.id)]


@visits_router.post("/notifications/{notification_id}/read", response_model=NotificationOut)
def mark_notification_read(
    notification_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    n = VisitRepository(db).get_notification(notification_id, current_user.id)
    if not n:
        raise HTTPException(status_code=404, detail="Notification not found.")
    n.is_read = True
    db.commit()
    db.refresh(n)
    return NotificationOut.model_validate(n)


@visits_router.post("/notifications/read-all")
def mark_all_notifications_read(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.query(Notification).filter(Notification.user_id == current_user.id, Notification.is_read == False).update(  # noqa: E712
        {"is_read": True}
    )
    db.commit()
    return {"status": "ok"}


@visits_router.post("/notifications/broadcast-on-duty", response_model=BroadcastNotificationOut)
async def broadcast_notification_to_constables(
    payload: BroadcastNotificationRequest,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    now_utc = datetime.now(timezone.utc)
    repo = VisitRepository(db)
    active_constables = repo.list_constables(active_only=True)

    prisoner = repo.get_prisoner(payload.prisoner_id) if payload.prisoner_id else None
    visitor = repo.get_visitor(payload.visitor_id) if payload.visitor_id else None
    room = repo.get_room(payload.room_id) if payload.room_id else None

    if payload.prisoner_id and not prisoner:
        raise HTTPException(status_code=404, detail="Selected prisoner not found.")
    if payload.visitor_id and not visitor:
        raise HTTPException(status_code=404, detail="Selected visitor not found.")

    # Auto-build structured title & message from Prisoner + Visitor details
    auto_title = payload.title.strip() if payload.title else ""
    if not auto_title:
        if prisoner:
            auto_title = f"Visit Alert: {prisoner.prisoner_code} {prisoner.full_name}"
        else:
            auto_title = "Prison Operations Alert"

    parts: List[str] = []
    if prisoner:
        parts.append(
            f"Prisoner: {prisoner.full_name} ({prisoner.prisoner_code}), "
            f"Block {prisoner.block_ward or '-'}, Cell {prisoner.cell_number or '-'}"
            + (f", Details: {prisoner.admin_notes}" if prisoner.admin_notes else "")
        )
    if visitor:
        parts.append(
            f"Visitor: {visitor.full_name} ({visitor.visitor_code}, {visitor.relationship_type})"
            + (f", Ph: {visitor.phone}" if visitor.phone else "")
        )
    if room:
        parts.append(f"Room: {room.room_number} ({room.location})")
    if payload.note and payload.note.strip():
        parts.append(f"Note: {payload.note.strip()}")

    auto_message = payload.message.strip() if payload.message and payload.message.strip() else " | ".join(parts)
    if not auto_message:
        raise HTTPException(status_code=400, detail="Select a prisoner/visitor or enter a notification message.")

    targets: List[Constable] = []
    mode = payload.target_mode.upper()
    if mode == "SPECIFIC" and payload.constable_id:
        c = repo.get_constable(payload.constable_id)
        if not c or not c.is_active:
            raise HTTPException(status_code=404, detail="Selected active constable not found.")
        targets.append(c)
    else:
        for c in active_constables:
            if mode == "ALL_ACTIVE":
                targets.append(c)
            else:
                on_shift = (
                    db.query(DutyShift.id)
                    .filter(
                        DutyShift.constable_id == c.id,
                        DutyShift.is_active == True,  # noqa: E712
                        DutyShift.start_time <= now_utc,
                        DutyShift.end_time >= now_utc,
                    )
                    .first()
                    is not None
                )
                if not on_shift:
                    continue
                if mode == "ON_DUTY_FREE":
                    busy = repo.has_constable_overlap(c.id, now_utc, now_utc + timedelta(minutes=1))
                    if busy:
                        continue
                targets.append(c)

    created_notifs: List[Notification] = []
    recipients: List[BroadcastRecipientOut] = []
    for c in targets:
        # Link to matching active assignment if one exists for this constable & prisoner
        linked_assignment_id = None
        if prisoner:
            from app.models.entities import Assignment
            from app.repositories.visit_repo import ACTIVE_ASSIGNMENT_STATUSES

            match = (
                db.query(Assignment.id)
                .filter(
                    Assignment.constable_id == c.id,
                    Assignment.prisoner_id == prisoner.id,
                    Assignment.status.in_(ACTIVE_ASSIGNMENT_STATUSES),
                )
                .order_by(Assignment.start_time.asc())
                .first()
            )
            if match:
                linked_assignment_id = match[0]

        n = Notification(
            user_id=c.user_id,
            assignment_id=linked_assignment_id,
            title=auto_title,
            message=auto_message,
        )
        db.add(n)
        created_notifs.append(n)
        recipients.append(
            BroadcastRecipientOut(
                constable_code=c.constable_code,
                full_name=c.full_name,
                badge_number=c.badge_number,
            )
        )

    db.commit()
    for n in created_notifs:
        db.refresh(n)
        await visit_notification_hub.send_to_user(n.user_id, _push_notification_payload(n))

    return BroadcastNotificationOut(sent_count=len(recipients), recipients=recipients)


@visits_ws_router.websocket("/ws/notifications")
async def notifications_websocket(
    websocket: WebSocket,
    token: Optional[str] = Query(default=None),
):
    if not token:
        await websocket.close(code=1008)
        return
    try:
        payload = decode_access_token(token)
        user_id = payload.get("sub")
        if not user_id:
            await websocket.close(code=1008)
            return
    except Exception:
        await websocket.close(code=1008)
        return

    from app.core.database import SessionLocal

    check_db = SessionLocal()
    try:
        u = check_db.query(User).filter(User.id == user_id).first()
        if not u or not u.is_active:
            await websocket.close(code=4403)
            return
    finally:
        check_db.close()

    await visit_notification_hub.connect(user_id, websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        await visit_notification_hub.disconnect(user_id, websocket)
