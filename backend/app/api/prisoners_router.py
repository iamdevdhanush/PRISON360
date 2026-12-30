"""Prison & Prisoner Management API router with strict RBAC, prison-level isolation, and immutable-style history."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user, get_user_permissions, require_permissions
from app.models.entities import (
    Alert,
    ApprovedContact,
    Assignment,
    AudioSource,
    CellMovement,
    Incident,
    LiveSession,
    Prison,
    PrisonCell,
    Prisoner,
    PrisonerHistoryEvent,
    Recording,
    User,
)
from app.schemas.api import (
    AlertOut,
    ApprovedContactCreate,
    ApprovedContactOut,
    ApprovedContactUpdate,
    CellMovementOut,
    CellTransferRequest,
    IncidentOut,
    LiveSessionOut,
    PrisonCellCreate,
    PrisonCellOut,
    PrisonCellUpdate,
    PrisonCreate,
    PrisonOut,
    PrisonUpdate,
    PrisonerCreate,
    PrisonerHistoryEventOut,
    PrisonerOut,
    PrisonerUpdate,
    RecordingOut,
)
from app.services.audit import record_audit_event
from app.services.prison_records import (
    cell_occupancy_count,
    find_or_create_cell_for_prisoner,
    make_cell_code,
    serialize_cell,
)

prisoners_router = APIRouter()


def _is_global_admin(user: User) -> bool:
    return "*" in get_user_permissions(user)


def _assert_prison_access(user: User, prison_id: str) -> None:
    """Enforce prison-level isolation: scoped officers may only access their assigned prison."""
    if _is_global_admin(user):
        return
    if user.prison_id and user.prison_id != prison_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: this record belongs to a different prison facility.",
        )


def _short_code(prefix: str) -> str:
    return f"{prefix}-{datetime.now(timezone.utc).strftime('%Y')}-{uuid.uuid4().hex[:6].upper()}"


def _log_history(
    db: Session,
    prisoner_id: str,
    actor: User,
    event_type: str,
    summary: str,
    prev: Optional[dict] = None,
    new: Optional[dict] = None,
) -> None:
    db.add(
        PrisonerHistoryEvent(
            prisoner_id=prisoner_id,
            actor_id=actor.id,
            actor_email=actor.email,
            actor_role=actor.role.code if actor.role else "SYSTEM",
            event_type=event_type,
            summary=summary,
            previous_values=prev or {},
            new_values=new or {},
        )
    )


def _serialize_prison(prison: Prison, db: Session) -> PrisonOut:
    return PrisonOut(
        id=prison.id,
        code=prison.code,
        name=prison.name,
        location=prison.location,
        permissions_config=dict(prison.permissions_config or {}),
        is_active=prison.is_active,
        created_at=prison.created_at,
        prisoner_count=db.query(func.count(Prisoner.id)).filter(Prisoner.prison_id == prison.id).scalar() or 0,
        officer_count=db.query(func.count(User.id)).filter(User.prison_id == prison.id).scalar() or 0,
        source_count=db.query(func.count(AudioSource.id)).filter(AudioSource.prison_id == prison.id).scalar() or 0,
    )


def _serialize_prisoner(p: Prisoner, db: Session) -> PrisonerOut:
    contact_count = db.query(func.count(ApprovedContact.id)).filter(ApprovedContact.prisoner_id == p.id).scalar() or 0
    approved_count = (
        db.query(func.count(ApprovedContact.id))
        .filter(ApprovedContact.prisoner_id == p.id, ApprovedContact.approval_status == "APPROVED")
        .scalar()
        or 0
    )
    cell_cap: Optional[int] = None
    cell_occ = 0
    if p.cell_id:
        cell_obj = db.query(PrisonCell).filter(PrisonCell.id == p.cell_id).first()
        if cell_obj:
            cell_cap = cell_obj.capacity
            cell_occ = cell_occupancy_count(db, cell_obj.id)
    return PrisonerOut(
        id=p.id,
        prisoner_code=p.prisoner_code,
        official_ref=p.official_ref,
        full_name=p.full_name,
        prison_id=p.prison_id,
        prison_name=p.prison.name if p.prison else "",
        prison_code=p.prison.code if p.prison else "",
        cell_id=p.cell_id,
        block_ward=p.block_ward,
        cell_number=p.cell_number,
        cell_capacity=cell_cap,
        cell_occupancy=cell_occ,
        crime_category=p.crime_category or "",
        ipc_sections=p.ipc_sections or "",
        case_number=p.case_number or p.official_ref or "",
        custody_type=p.custody_type or "Under-trial",
        risk_level=p.risk_level or "STANDARD",
        admission_date=p.admission_date,
        record_status=p.record_status,
        calling_allowed=p.calling_allowed,
        calling_restriction_reason=p.calling_restriction_reason,
        admin_notes=p.admin_notes,
        created_at=p.created_at,
        updated_at=p.updated_at,
        contact_count=contact_count,
        approved_contact_count=approved_count,
    )


# ==============================================================================
# MULTI-PRISON MANAGEMENT
# ==============================================================================
@prisoners_router.get("/prisons", response_model=List[PrisonOut], tags=["Prisons"])
def list_prisons(current_user: User = Depends(require_permissions("prisoners:view")), db: Session = Depends(get_db)):
    q = db.query(Prison)
    if not _is_global_admin(current_user) and current_user.prison_id:
        q = q.filter(Prison.id == current_user.prison_id)
    return [_serialize_prison(p, db) for p in q.order_by(Prison.name.asc()).all()]


@prisoners_router.post("/prisons", response_model=PrisonOut, status_code=201, tags=["Prisons"])
def create_prison(
    payload: PrisonCreate,
    request: Request,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    code = payload.code.strip().upper()
    if db.query(Prison).filter(Prison.code == code).first():
        raise HTTPException(status_code=409, detail=f"Prison code '{code}' already exists.")
    prison = Prison(
        code=code,
        name=payload.name.strip(),
        location=payload.location.strip(),
        permissions_config=payload.permissions_config,
        is_active=True,
    )
    db.add(prison)
    db.flush()
    record_audit_event(
        db,
        action="PRISON_CREATED",
        resource_type="PRISON",
        resource_id=prison.id,
        actor=current_user,
        details={"code": prison.code, "name": prison.name},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(prison)
    return _serialize_prison(prison, db)


@prisoners_router.patch("/prisons/{prison_id}", response_model=PrisonOut, tags=["Prisons"])
def update_prison(
    prison_id: str,
    payload: PrisonUpdate,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    prison = db.query(Prison).filter(Prison.id == prison_id).first()
    if not prison:
        raise HTTPException(status_code=404, detail="Prison not found.")
    if payload.name is not None:
        prison.name = payload.name.strip()
    if payload.location is not None:
        prison.location = payload.location.strip()
    if payload.permissions_config is not None:
        prison.permissions_config = payload.permissions_config
    if payload.is_active is not None:
        prison.is_active = payload.is_active
    record_audit_event(db, action="PRISON_UPDATED", resource_type="PRISON", resource_id=prison.id, actor=current_user)
    db.commit()
    db.refresh(prison)
    return _serialize_prison(prison, db)


# ==============================================================================
# CELL OCCUPANCY & MANAGEMENT
# ==============================================================================
@prisoners_router.get("/cells", response_model=List[PrisonCellOut], tags=["Prisoners"])
def list_cells(
    prison_id: Optional[str] = None,
    active_only: bool = True,
    current_user: User = Depends(require_permissions("prisoners:view")),
    db: Session = Depends(get_db),
):
    q = db.query(PrisonCell)
    if not _is_global_admin(current_user) and current_user.prison_id:
        q = q.filter(PrisonCell.prison_id == current_user.prison_id)
    elif prison_id:
        q = q.filter(PrisonCell.prison_id == prison_id)
    if active_only:
        q = q.filter(PrisonCell.is_active == True)  # noqa: E712
    cells = q.order_by(PrisonCell.block_ward.asc(), PrisonCell.cell_number.asc()).all()
    return [serialize_cell(db, c) for c in cells]


@prisoners_router.post("/cells", response_model=PrisonCellOut, status_code=201, tags=["Prisoners"])
def create_cell(
    payload: PrisonCellCreate,
    request: Request,
    current_user: User = Depends(require_permissions("prisoners:manage")),
    db: Session = Depends(get_db),
):
    prison = db.query(Prison).filter(Prison.id == payload.prison_id).first()
    if not prison:
        raise HTTPException(status_code=404, detail="Assigned prison not found.")
    _assert_prison_access(current_user, prison.id)

    blk = payload.block_ward.strip()
    num = payload.cell_number.strip()
    dup = (
        db.query(PrisonCell)
        .filter(
            PrisonCell.prison_id == prison.id,
            func.lower(PrisonCell.block_ward) == blk.lower(),
            func.lower(PrisonCell.cell_number) == num.lower(),
        )
        .first()
    )
    if dup:
        raise HTTPException(status_code=409, detail=f"Cell '{blk} · {num}' already exists in {prison.code}.")

    code = (payload.cell_code or make_cell_code(prison.code, blk, num)).strip().upper()
    if db.query(PrisonCell).filter(PrisonCell.cell_code == code).first():
        raise HTTPException(status_code=409, detail=f"Cell code '{code}' already exists.")

    cell = PrisonCell(
        cell_code=code,
        prison_id=prison.id,
        block_ward=blk,
        cell_number=num,
        capacity=payload.capacity,
        is_active=True,
    )
    db.add(cell)
    db.flush()
    record_audit_event(
        db,
        action="CELL_CREATED",
        resource_type="PRISON_CELL",
        resource_id=cell.id,
        actor=current_user,
        details={"cell_code": cell.cell_code, "block_ward": blk, "cell_number": num, "capacity": payload.capacity},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(cell)
    return serialize_cell(db, cell)


@prisoners_router.patch("/cells/{cell_id}", response_model=PrisonCellOut, tags=["Prisoners"])
def update_cell(
    cell_id: str,
    payload: PrisonCellUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("prisoners:manage")),
    db: Session = Depends(get_db),
):
    cell = db.query(PrisonCell).filter(PrisonCell.id == cell_id).first()
    if not cell:
        raise HTTPException(status_code=404, detail="Cell not found.")
    _assert_prison_access(current_user, cell.prison_id)

    occ = cell_occupancy_count(db, cell.id)
    if payload.capacity is not None:
        if payload.capacity < occ:
            raise HTTPException(
                status_code=409,
                detail=f"Cannot set capacity to {payload.capacity}: cell currently holds {occ} active prisoner(s).",
            )
        cell.capacity = payload.capacity
    if payload.is_active is not None:
        if not payload.is_active and occ > 0:
            raise HTTPException(status_code=409, detail=f"Transfer {occ} active prisoner(s) before deactivating cell.")
        cell.is_active = payload.is_active

    record_audit_event(
        db,
        action="CELL_UPDATED",
        resource_type="PRISON_CELL",
        resource_id=cell.id,
        actor=current_user,
        details={"capacity": cell.capacity, "is_active": cell.is_active},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(cell)
    return serialize_cell(db, cell)


# ==============================================================================
# PRISONER DIRECTORY & PROFILES
# ==============================================================================
@prisoners_router.get("/prisoners", response_model=List[PrisonerOut], tags=["Prisoners"])
def list_prisoners(
    search: Optional[str] = None,
    prison_id: Optional[str] = None,
    cell_id: Optional[str] = None,
    block_ward: Optional[str] = None,
    record_status: Optional[str] = Query(default=None, alias="status"),
    calling_allowed: Optional[bool] = None,
    current_user: User = Depends(require_permissions("prisoners:view")),
    db: Session = Depends(get_db),
):
    q = db.query(Prisoner)
    # Enforce prison-level isolation
    if not _is_global_admin(current_user) and current_user.prison_id:
        q = q.filter(Prisoner.prison_id == current_user.prison_id)
    elif prison_id:
        q = q.filter(Prisoner.prison_id == prison_id)

    if search and search.strip():
        like = f"%{search.strip()}%"
        q = q.filter(
            or_(
                Prisoner.prisoner_code.ilike(like),
                Prisoner.official_ref.ilike(like),
                Prisoner.full_name.ilike(like),
                Prisoner.block_ward.ilike(like),
                Prisoner.cell_number.ilike(like),
            )
        )
    if cell_id:
        q = q.filter(Prisoner.cell_id == cell_id)
    if block_ward:
        q = q.filter(Prisoner.block_ward.ilike(f"%{block_ward.strip()}%"))
    if record_status:
        q = q.filter(Prisoner.record_status == record_status.upper())
    if calling_allowed is not None:
        q = q.filter(Prisoner.calling_allowed == calling_allowed)

    rows = q.order_by(Prisoner.created_at.desc()).all()
    return [_serialize_prisoner(p, db) for p in rows]


@prisoners_router.post("/prisoners", response_model=PrisonerOut, status_code=201, tags=["Prisoners"])
def register_prisoner(
    payload: PrisonerCreate,
    request: Request,
    current_user: User = Depends(require_permissions("prisoners:manage")),
    db: Session = Depends(get_db),
):
    prison = db.query(Prison).filter(Prison.id == payload.prison_id).first()
    if not prison:
        raise HTTPException(status_code=404, detail="Assigned prison not found.")
    _assert_prison_access(current_user, prison.id)

    ref_clean = payload.official_ref.strip()
    name_clean = payload.full_name.strip()
    if not ref_clean or not name_clean:
        raise HTTPException(status_code=400, detail="Full name and official admission reference are required.")

    custom_code = (payload.prisoner_code or "").strip().upper()
    if custom_code:
        if db.query(Prisoner).filter(func.lower(Prisoner.prisoner_code) == custom_code.lower()).first():
            raise HTTPException(status_code=409, detail=f"Prison ID '{custom_code}' already exists.")
    if db.query(Prisoner).filter(func.lower(Prisoner.official_ref) == ref_clean.lower()).first():
        raise HTTPException(
            status_code=409,
            detail=f"An admission record with official reference '{ref_clean}' already exists.",
        )

    assigned_cell: Optional[PrisonCell] = None
    block_val = payload.block_ward.strip()
    cell_val = payload.cell_number.strip()
    if payload.cell_id:
        assigned_cell = db.query(PrisonCell).filter(PrisonCell.id == payload.cell_id).first()
        if not assigned_cell or not assigned_cell.is_active:
            raise HTTPException(status_code=404, detail="Selected cell was not found or is inactive.")
        if assigned_cell.prison_id != prison.id:
            raise HTTPException(status_code=400, detail="Selected cell belongs to a different prison.")
        block_val = assigned_cell.block_ward
        cell_val = assigned_cell.cell_number
    elif block_val and cell_val:
        assigned_cell = find_or_create_cell_for_prisoner(db, prison, block_val, cell_val, default_capacity=2)

    if assigned_cell and payload.record_status.upper() == "ACTIVE":
        occ = cell_occupancy_count(db, assigned_cell.id)
        if occ >= assigned_cell.capacity:
            raise HTTPException(
                status_code=409,
                detail=f"Cell {assigned_cell.block_ward} · {assigned_cell.cell_number} is at full capacity ({occ}/{assigned_cell.capacity}). Select another cell.",
            )

    prisoner = Prisoner(
        prisoner_code=custom_code or _short_code("PRS"),
        official_ref=ref_clean,
        full_name=name_clean,
        prison_id=prison.id,
        cell_id=assigned_cell.id if assigned_cell else None,
        block_ward=block_val,
        cell_number=cell_val,
        crime_category=payload.crime_category.strip(),
        ipc_sections=payload.ipc_sections.strip(),
        case_number=payload.case_number.strip() or ref_clean,
        custody_type=payload.custody_type.strip() or "Under-trial",
        risk_level=payload.risk_level.strip().upper() or "STANDARD",
        admission_date=payload.admission_date,
        record_status=payload.record_status.upper(),
        calling_allowed=payload.calling_allowed,
        calling_restriction_reason=payload.calling_restriction_reason.strip(),
        admin_notes=payload.admin_notes.strip(),
        created_by_id=current_user.id,
    )
    db.add(prisoner)
    db.flush()

    if assigned_cell:
        db.add(
            CellMovement(
                prisoner_id=prisoner.id,
                from_cell_id=None,
                from_block_ward="",
                from_cell_number="",
                to_cell_id=assigned_cell.id,
                to_block_ward=assigned_cell.block_ward,
                to_cell_number=assigned_cell.cell_number,
                moved_at=datetime.now(timezone.utc),
                reason="Initial Admission Assignment",
                approving_officer_id=current_user.id,
                approving_officer_name=current_user.full_name,
                recorded_by_id=current_user.id,
                recorded_by_email=current_user.email,
            )
        )

    _log_history(
        db,
        prisoner.id,
        current_user,
        "PRISONER_REGISTERED",
        f"Admitted prisoner {prisoner.prisoner_code} in {prison.name}" + (f" ({block_val} · {cell_val})" if cell_val else "") + ".",
        prev={},
        new={
            "prisoner_code": prisoner.prisoner_code,
            "official_ref": prisoner.official_ref,
            "full_name": prisoner.full_name,
            "prison": prison.code,
            "block_ward": prisoner.block_ward,
            "cell_number": prisoner.cell_number,
            "admission_date": prisoner.admission_date,
            "record_status": prisoner.record_status,
            "calling_allowed": prisoner.calling_allowed,
        },
    )
    record_audit_event(
        db,
        action="PRISONER_REGISTERED",
        resource_type="PRISONER",
        resource_id=prisoner.id,
        actor=current_user,
        details={
            "prisoner_code": prisoner.prisoner_code,
            "official_ref": prisoner.official_ref,
            "prison_id": prison.id,
            "cell_id": prisoner.cell_id,
        },
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(prisoner)
    return _serialize_prisoner(prisoner, db)


@prisoners_router.get("/prisoners/{prisoner_id}", tags=["Prisoners"])
def get_prisoner_profile(
    prisoner_id: str,
    current_user: User = Depends(require_permissions("prisoners:view")),
    db: Session = Depends(get_db),
):
    prisoner = db.query(Prisoner).filter(Prisoner.id == prisoner_id).first()
    if not prisoner:
        raise HTTPException(status_code=404, detail="Prisoner record not found.")
    _assert_prison_access(current_user, prisoner.prison_id)

    perms = get_user_permissions(current_user)
    can_view_contacts = "*" in perms or "contacts:view" in perms or "prisoners:manage" in perms
    can_view_monitoring = "*" in perms or "recordings:view" in perms or "live:monitor" in perms

    contacts = []
    if can_view_contacts:
        contacts = [
            ApprovedContactOut.model_validate(c).model_dump(mode="json")
            for c in db.query(ApprovedContact)
            .filter(ApprovedContact.prisoner_id == prisoner.id)
            .order_by(ApprovedContact.created_at.desc())
            .all()
        ]

    sessions = []
    recordings = []
    alerts = []
    incidents = []
    if can_view_monitoring:
        s_rows = (
            db.query(LiveSession)
            .filter(LiveSession.prisoner_id == prisoner.id)
            .order_by(LiveSession.started_at.desc())
            .all()
        )
        sessions = [LiveSessionOut.model_validate(s).model_dump(mode="json") for s in s_rows]

        r_rows = (
            db.query(Recording)
            .filter(Recording.prisoner_id == prisoner.id)
            .order_by(Recording.created_at.desc())
            .all()
        )
        rec_ids = [r.id for r in r_rows]
        recordings = [
            {
                "id": r.id,
                "reference_code": r.reference_code,
                "title": r.title,
                "duration_seconds": r.duration_seconds,
                "processing_status": r.processing_status,
                "created_at": r.created_at.isoformat(),
                "identity_note": "Calling-system reference only; speakers remain unverified until independently established.",
            }
            for r in r_rows
        ]
        if rec_ids:
            a_rows = db.query(Alert).filter(Alert.recording_id.in_(rec_ids)).order_by(Alert.created_at.desc()).all()
            alerts = [
                {
                    "id": a.id,
                    "alert_code": a.alert_code,
                    "category_name": a.category_name,
                    "priority": a.priority,
                    "status": a.status,
                    "summary": a.summary,
                    "created_at": a.created_at.isoformat(),
                }
                for a in a_rows
            ]
            i_rows = db.query(Incident).filter(Incident.recording_id.in_(rec_ids)).order_by(Incident.created_at.desc()).all()
            incidents = [
                {
                    "id": i.id,
                    "reference_code": i.reference_code,
                    "title": i.title,
                    "priority": i.priority,
                    "status": i.status,
                    "created_at": i.created_at.isoformat(),
                }
                for i in i_rows
            ]

    history = [
        PrisonerHistoryEventOut.model_validate(h).model_dump(mode="json")
        for h in db.query(PrisonerHistoryEvent)
        .filter(PrisonerHistoryEvent.prisoner_id == prisoner.id)
        .order_by(PrisonerHistoryEvent.created_at.desc())
        .all()
    ]

    return {
        "prisoner": _serialize_prisoner(prisoner, db).model_dump(mode="json"),
        "contacts": contacts,
        "contacts_restricted": not can_view_contacts,
        "sessions": sessions,
        "recordings": recordings,
        "alerts": alerts,
        "incidents": incidents,
        "history": history,
    }


@prisoners_router.patch("/prisoners/{prisoner_id}", response_model=PrisonerOut, tags=["Prisoners"])
def update_prisoner(
    prisoner_id: str,
    payload: PrisonerUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("prisoners:manage")),
    db: Session = Depends(get_db),
):
    prisoner = db.query(Prisoner).filter(Prisoner.id == prisoner_id).first()
    if not prisoner:
        raise HTTPException(status_code=404, detail="Prisoner record not found.")
    _assert_prison_access(current_user, prisoner.prison_id)

    prev: dict = {}
    new: dict = {}
    fields = payload.model_dump(exclude_unset=True)

    if "prison_id" in fields and fields["prison_id"] != prisoner.prison_id:
        target = db.query(Prison).filter(Prison.id == fields["prison_id"]).first()
        if not target:
            raise HTTPException(status_code=404, detail="Target prison not found.")
        _assert_prison_access(current_user, target.id)

    calling_changed = False
    for k, v in fields.items():
        if v is None:
            continue
        old_val = getattr(prisoner, k)
        if old_val != v:
            prev[k] = old_val
            new[k] = v
            setattr(prisoner, k, v.upper() if k == "record_status" else v)
            if k in ("calling_allowed", "calling_restriction_reason"):
                calling_changed = True

    if new:
        event_type = "CALLING_PERMISSION_CHANGED" if calling_changed else "PRISONER_UPDATED"
        _log_history(
            db,
            prisoner.id,
            current_user,
            event_type,
            f"Updated fields: {', '.join(new.keys())}.",
            prev=prev,
            new=new,
        )
        record_audit_event(
            db,
            action=event_type,
            resource_type="PRISONER",
            resource_id=prisoner.id,
            actor=current_user,
            details={"previous": prev, "new": new},
            ip_address=request.client.host if request.client else None,
        )
        db.commit()
        db.refresh(prisoner)

    return _serialize_prisoner(prisoner, db)


@prisoners_router.get("/prisoners/{prisoner_id}/movements", response_model=List[CellMovementOut], tags=["Prisoners"])
def list_prisoner_movements(
    prisoner_id: str,
    current_user: User = Depends(require_permissions("prisoners:view")),
    db: Session = Depends(get_db),
):
    prisoner = db.query(Prisoner).filter(Prisoner.id == prisoner_id).first()
    if not prisoner:
        raise HTTPException(status_code=404, detail="Prisoner record not found.")
    _assert_prison_access(current_user, prisoner.prison_id)
    rows = (
        db.query(CellMovement)
        .filter(CellMovement.prisoner_id == prisoner.id)
        .order_by(CellMovement.moved_at.desc(), CellMovement.created_at.desc())
        .all()
    )
    return [CellMovementOut.model_validate(m) for m in rows]


@prisoners_router.post("/prisoners/{prisoner_id}/transfer", tags=["Prisoners"])
def transfer_prisoner_cell(
    prisoner_id: str,
    payload: CellTransferRequest,
    request: Request,
    current_user: User = Depends(require_permissions("prisoners:manage")),
    db: Session = Depends(get_db),
):
    prisoner = db.query(Prisoner).filter(Prisoner.id == prisoner_id).first()
    if not prisoner:
        raise HTTPException(status_code=404, detail="Prisoner record not found.")
    _assert_prison_access(current_user, prisoner.prison_id)

    target_cell = db.query(PrisonCell).filter(PrisonCell.id == payload.to_cell_id).first()
    if not target_cell or not target_cell.is_active:
        raise HTTPException(status_code=404, detail="Destination cell not found or inactive.")
    if target_cell.prison_id != prisoner.prison_id:
        raise HTTPException(status_code=400, detail="Destination cell belongs to a different prison facility.")
    if prisoner.cell_id == target_cell.id:
        raise HTTPException(status_code=400, detail="Prisoner is already assigned to this cell.")

    occ = cell_occupancy_count(db, target_cell.id)
    if occ >= target_cell.capacity:
        raise HTTPException(
            status_code=409,
            detail=f"Transfer blocked: {target_cell.block_ward} · {target_cell.cell_number} is already at full capacity ({occ}/{target_cell.capacity}).",
        )

    approver_name = (payload.approving_officer_name or "").strip()
    approver_id = payload.approving_officer_id
    if approver_id:
        approver_user = db.query(User).filter(User.id == approver_id).first()
        if approver_user:
            approver_name = approver_user.full_name
    if not approver_name:
        approver_id = current_user.id
        approver_name = current_user.full_name

    prev_cell_id = prisoner.cell_id
    prev_block = prisoner.block_ward or ""
    prev_num = prisoner.cell_number or ""
    moved_at = payload.moved_at or datetime.now(timezone.utc)

    movement = CellMovement(
        prisoner_id=prisoner.id,
        from_cell_id=prev_cell_id,
        from_block_ward=prev_block,
        from_cell_number=prev_num,
        to_cell_id=target_cell.id,
        to_block_ward=target_cell.block_ward,
        to_cell_number=target_cell.cell_number,
        moved_at=moved_at,
        reason=payload.reason.strip(),
        approving_officer_id=approver_id,
        approving_officer_name=approver_name,
        recorded_by_id=current_user.id,
        recorded_by_email=current_user.email,
    )
    db.add(movement)

    prisoner.cell_id = target_cell.id
    prisoner.block_ward = target_cell.block_ward
    prisoner.cell_number = target_cell.cell_number

    _log_history(
        db,
        prisoner.id,
        current_user,
        "CELL_TRANSFERRED",
        f"Transferred from {(prev_block + ' · ' + prev_num) if prev_num else 'Unassigned'} to {target_cell.block_ward} · {target_cell.cell_number}. Approved by {approver_name}. Reason: {payload.reason.strip()}",
        prev={"cell_id": prev_cell_id, "block_ward": prev_block, "cell_number": prev_num},
        new={"cell_id": target_cell.id, "block_ward": target_cell.block_ward, "cell_number": target_cell.cell_number, "approving_officer": approver_name},
    )
    record_audit_event(
        db,
        action="CELL_TRANSFERRED",
        resource_type="PRISONER",
        resource_id=prisoner.id,
        actor=current_user,
        details={
            "prisoner_code": prisoner.prisoner_code,
            "from_cell": f"{prev_block} {prev_num}".strip(),
            "to_cell": f"{target_cell.block_ward} {target_cell.cell_number}",
            "approving_officer": approver_name,
            "reason": payload.reason.strip(),
        },
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(prisoner)
    db.refresh(movement)
    return {
        "prisoner": _serialize_prisoner(prisoner, db).model_dump(mode="json"),
        "movement": CellMovementOut.model_validate(movement).model_dump(mode="json"),
    }


@prisoners_router.delete("/prisoners/{prisoner_id}", status_code=200, tags=["Prisoners"])
def delete_or_archive_prisoner(
    prisoner_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("prisoners:manage")),
    db: Session = Depends(get_db),
):
    prisoner = db.query(Prisoner).filter(Prisoner.id == prisoner_id).first()
    if not prisoner:
        raise HTTPException(status_code=404, detail="Prisoner record not found.")
    _assert_prison_access(current_user, prisoner.prison_id)

    has_visits = db.query(Assignment.id).filter(Assignment.prisoner_id == prisoner.id).first()
    has_recs = db.query(Recording.id).filter(Recording.prisoner_id == prisoner.id).first()
    has_sessions = db.query(LiveSession.id).filter(LiveSession.prisoner_id == prisoner.id).first()
    if has_visits or has_recs or has_sessions:
        raise HTTPException(
            status_code=409,
            detail="Cannot permanently delete prisoner with linked visits, calls, or recordings. Update status to RELEASED or ARCHIVED instead.",
        )

    code = prisoner.prisoner_code
    name = prisoner.full_name
    db.delete(prisoner)
    record_audit_event(
        db,
        action="PRISONER_DELETED",
        resource_type="PRISONER",
        resource_id=prisoner_id,
        actor=current_user,
        details={"prisoner_code": code, "full_name": name},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    return {"deleted": True, "prisoner_code": code}


# ==============================================================================
# APPROVED CONTACTS (WITH PRIVILEGED LEGAL GUARD)
# ==============================================================================
@prisoners_router.get("/prisoners/{prisoner_id}/contacts", response_model=List[ApprovedContactOut], tags=["Contacts"])
def list_prisoner_contacts(
    prisoner_id: str,
    current_user: User = Depends(require_permissions("contacts:view")),
    db: Session = Depends(get_db),
):
    prisoner = db.query(Prisoner).filter(Prisoner.id == prisoner_id).first()
    if not prisoner:
        raise HTTPException(status_code=404, detail="Prisoner record not found.")
    _assert_prison_access(current_user, prisoner.prison_id)
    rows = (
        db.query(ApprovedContact)
        .filter(ApprovedContact.prisoner_id == prisoner.id)
        .order_by(ApprovedContact.created_at.desc())
        .all()
    )
    return [ApprovedContactOut.model_validate(c) for c in rows]


@prisoners_router.post("/prisoners/{prisoner_id}/contacts", response_model=ApprovedContactOut, status_code=201, tags=["Contacts"])
def add_prisoner_contact(
    prisoner_id: str,
    payload: ApprovedContactCreate,
    request: Request,
    current_user: User = Depends(require_permissions("contacts:manage")),
    db: Session = Depends(get_db),
):
    prisoner = db.query(Prisoner).filter(Prisoner.id == prisoner_id).first()
    if not prisoner:
        raise HTTPException(status_code=404, detail="Prisoner record not found.")
    _assert_prison_access(current_user, prisoner.prison_id)

    contact = ApprovedContact(
        contact_code=_short_code("CNT"),
        prisoner_id=prisoner.id,
        contact_name=payload.contact_name.strip(),
        relationship_type=payload.relationship_type.strip(),
        verified_reference=payload.verified_reference.strip(),
        is_legal_privileged=payload.is_legal_privileged,
        approval_status="PENDING",
        calling_permission_status="RESTRICTED",
        notes=payload.notes.strip(),
    )
    db.add(contact)
    db.flush()

    _log_history(
        db,
        prisoner.id,
        current_user,
        "CONTACT_ADDED",
        f"Added contact {contact.contact_code} ({contact.relationship_type}){' [Privileged Legal]' if contact.is_legal_privileged else ''}.",
        prev={},
        new={"contact_code": contact.contact_code, "relationship_type": contact.relationship_type, "is_legal_privileged": contact.is_legal_privileged},
    )
    record_audit_event(
        db,
        action="CONTACT_ADDED",
        resource_type="APPROVED_CONTACT",
        resource_id=contact.id,
        actor=current_user,
        details={"prisoner_id": prisoner.id, "contact_code": contact.contact_code, "is_legal_privileged": contact.is_legal_privileged},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(contact)
    return ApprovedContactOut.model_validate(contact)


@prisoners_router.patch("/contacts/{contact_id}", response_model=ApprovedContactOut, tags=["Contacts"])
def update_contact(
    contact_id: str,
    payload: ApprovedContactUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("contacts:manage")),
    db: Session = Depends(get_db),
):
    contact = db.query(ApprovedContact).filter(ApprovedContact.id == contact_id).first()
    if not contact:
        raise HTTPException(status_code=404, detail="Contact not found.")
    prisoner = db.query(Prisoner).filter(Prisoner.id == contact.prisoner_id).first()
    if not prisoner:
        raise HTTPException(status_code=404, detail="Parent prisoner not found.")
    _assert_prison_access(current_user, prisoner.prison_id)

    prev: dict = {}
    new: dict = {}
    fields = payload.model_dump(exclude_unset=True)
    for k, v in fields.items():
        if v is None:
            continue
        old_val = getattr(contact, k)
        norm = v.upper() if k in ("approval_status", "calling_permission_status") else v
        if old_val != norm:
            prev[k] = old_val
            new[k] = norm
            setattr(contact, k, norm)

    if new.get("approval_status") == "APPROVED":
        contact.verification_date = datetime.now(timezone.utc)
        contact.authorising_officer_id = current_user.id
        contact.authorising_officer_name = current_user.full_name

    if new:
        event_type = "CONTACT_APPROVED" if new.get("approval_status") == "APPROVED" else "CONTACT_UPDATED"
        _log_history(
            db,
            prisoner.id,
            current_user,
            event_type,
            f"Updated contact {contact.contact_code}: {', '.join(new.keys())}.",
            prev=prev,
            new=new,
        )
        record_audit_event(
            db,
            action=event_type,
            resource_type="APPROVED_CONTACT",
            resource_id=contact.id,
            actor=current_user,
            details={"prisoner_id": prisoner.id, "previous": prev, "new": new},
            ip_address=request.client.host if request.client else None,
        )
        db.commit()
        db.refresh(contact)

    return ApprovedContactOut.model_validate(contact)

