"""Visitor and Conversation History API router for authorised officers."""

from __future__ import annotations

import calendar
from datetime import date, datetime, time, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import require_permissions, require_roles
from app.core.storage import get_storage_backend
from app.models.entities import (
    Alert,
    Assignment,
    Detection,
    Prisoner,
    Recording,
    TranscriptSegment,
    User,
    Visitor,
)
from app.services.audit import record_audit_event
from app.services.visit_service import as_utc
from app.services.visitor_history_demo import seed_visitor_history_demo

visitor_history_router = APIRouter(prefix="/visitor-history", tags=["Visitor & Conversation History"])
IST = ZoneInfo("Asia/Kolkata")


def _is_global_admin(user: User) -> bool:
    return bool(user.role and "*" in (user.role.permissions or []))


def _assert_prison_access(user: User, prison_id: str) -> None:
    if _is_global_admin(user) or not user.prison_id:
        return
    if user.prison_id != prison_id:
        raise HTTPException(status_code=403, detail="Access restricted to your assigned prison.")


def _subtract_months(dt: datetime, months: int) -> datetime:
    year = dt.year
    month = dt.month - months
    while month <= 0:
        month += 12
        year -= 1
    day = min(dt.day, calendar.monthrange(year, month)[1])
    return dt.replace(year=year, month=month, day=day)


def _compute_recording_review_status(rec_id: str, db: Session) -> str:
    statuses = [row[0] for row in db.query(Alert.status).filter(Alert.recording_id == rec_id).all()]
    if not statuses:
        return "NONE"
    if any(s in ("ACKNOWLEDGED", "UNDER_REVIEW", "ESCALATED") for s in statuses):
        return "IN_REVIEW"
    if any(s == "NEW" for s in statuses):
        return "PENDING_REVIEW"
    return "REVIEWED"


def _resolve_date_window(
    range_preset: str,
    start_date: Optional[str],
    end_date: Optional[str],
) -> tuple[Optional[datetime], Optional[datetime], str]:
    now = datetime.now(timezone.utc)
    preset = (range_preset or "1y").lower().strip()
    if preset == "6m":
        return _subtract_months(now, 6), now, "6m"
    if preset == "1y":
        return _subtract_months(now, 12), now, "1y"
    if preset == "all":
        return None, None, "all"
    if preset == "custom":
        start_utc: Optional[datetime] = None
        end_utc: Optional[datetime] = None
        try:
            if start_date:
                d1 = date.fromisoformat(start_date.strip())
                start_utc = datetime.combine(d1, time.min, tzinfo=IST).astimezone(timezone.utc)
            if end_date:
                d2 = date.fromisoformat(end_date.strip())
                end_utc = datetime.combine(d2, time.max, tzinfo=IST).astimezone(timezone.utc)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid custom date format (expected YYYY-MM-DD).") from exc
        if start_utc and end_utc and end_utc < start_utc:
            raise HTTPException(status_code=400, detail="End date must be on or after start date.")
        return start_utc, end_utc, "custom"
    raise HTTPException(status_code=400, detail="Invalid range_preset. Use '6m', '1y', 'custom', or 'all'.")


def _build_recording_payload(
    rec: Recording,
    *,
    visit_id: str,
    assignment_code: str,
    visit_date_iso: str,
    visitor_info: Dict[str, Any],
    needle_lower: str,
    db: Session,
    storage,
) -> tuple[Dict[str, Any], List[Dict[str, Any]]]:
    segs = (
        db.query(TranscriptSegment)
        .filter(TranscriptSegment.recording_id == rec.id)
        .order_by(TranscriptSegment.segment_index.asc())
        .all()
    )
    dets = db.query(Detection).filter(Detection.recording_id == rec.id).all()
    alerts = db.query(Alert).filter(Alert.recording_id == rec.id).order_by(Alert.created_at.desc()).all()
    det_by_seg = {d.segment_id: d for d in dets if d.segment_id}
    alert_by_det = {al.detection_id: al for al in alerts}
    review_status = _compute_recording_review_status(rec.id, db)

    seg_list: List[Dict[str, Any]] = []
    matches: List[Dict[str, Any]] = []
    for s in segs:
        det = det_by_seg.get(s.id)
        al = alert_by_det.get(det.id) if det else None
        matched = bool(needle_lower and needle_lower in (s.text or "").lower())
        seg_list.append({
            "id": s.id,
            "segment_index": s.segment_index,
            "start_time_sec": s.start_time_sec,
            "end_time_sec": s.end_time_sec,
            "speaker_label": s.speaker_label,
            "speaker_uncertainty": s.speaker_uncertainty,
            "language_code": s.language_code,
            "language_label": s.language_label,
            "text": s.text,
            "is_flagged": s.is_flagged,
            "matches_query": matched,
            "detection": (
                {
                    "id": det.id,
                    "category_code": det.category_code,
                    "category_name": det.category_name,
                    "priority": det.priority,
                    "context_classification": det.context_classification,
                    "confidence": det.confidence,
                    "explanation": det.explanation,
                    "review_status": det.review_status,
                }
                if det
                else None
            ),
            "alert": (
                {
                    "id": al.id,
                    "alert_code": al.alert_code,
                    "status": al.status,
                    "officer_remarks": al.officer_remarks,
                }
                if al
                else None
            ),
        })
        if matched:
            matches.append({
                "visit_id": visit_id,
                "assignment_code": assignment_code,
                "visit_date": visit_date_iso,
                "visitor_id": visitor_info["id"],
                "visitor_code": visitor_info["visitor_code"],
                "visitor_name": visitor_info["full_name"],
                "recording_id": rec.id,
                "recording_ref": rec.reference_code,
                "segment_id": s.id,
                "start_time_sec": s.start_time_sec,
                "end_time_sec": s.end_time_sec,
                "speaker_label": s.speaker_label,
                "language_label": s.language_label,
                "text": s.text,
                "is_flagged": s.is_flagged,
                "priority": det.priority if det else None,
                "category_name": det.category_name if det else None,
                "review_status": review_status,
            })

    flagged_dets = [d for d in dets if d.category_code != "ROUTINE"]
    rec_payload = {
        "id": rec.id,
        "reference_code": rec.reference_code,
        "title": rec.title,
        "duration_seconds": rec.duration_seconds,
        "consent_status": rec.consent_status,
        "processing_status": rec.processing_status,
        "review_status": review_status,
        "asr_engine_used": rec.asr_engine_used,
        "detected_languages": rec.detected_languages or [],
        "waveform_peaks": rec.waveform_peaks or [],
        "integrity_hash_sha256": rec.integrity_hash_sha256,
        "has_audio_file": bool(rec.storage_key and storage.exists(rec.storage_key)),
        "is_demo_data": rec.is_demo_data,
        "flag_count": len(flagged_dets),
        "highest_priority": (
            sorted(flagged_dets, key=lambda d: {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3}.get(d.priority, 9))[0].priority
            if flagged_dets
            else None
        ),
        "segments": seg_list,
    }
    return rec_payload, matches


def _assert_visitor_history_role(user: User) -> None:
    allowed_roles = {
        "SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "SUPERVISOR",
        "CASE_OFFICER", "MONITORING_OFFICER", "OFFICER", "AUDITOR",
    }
    role_code = user.role.code if user.role else ""
    perms = set(user.role.permissions or []) if user.role else set()
    if "*" not in perms and role_code not in allowed_roles:
        raise HTTPException(
            status_code=403,
            detail="Your staff role is not authorised to access Visitor & Conversation History.",
        )


@visitor_history_router.get("/prisoners")
def search_prisoners_for_history(
    search: Optional[str] = Query(default=None),
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    _assert_visitor_history_role(current_user)
    q = db.query(Prisoner)
    if not _is_global_admin(current_user) and current_user.prison_id:
        q = q.filter(Prisoner.prison_id == current_user.prison_id)

    if search and search.strip():
        like = f"%{search.strip()}%"
        q = q.filter(
            or_(
                Prisoner.prisoner_code.ilike(like),
                Prisoner.official_ref.ilike(like),
                Prisoner.full_name.ilike(like),
                Prisoner.block_ward.ilike(like),
            )
        )

    prisoners = q.order_by(Prisoner.created_at.desc()).limit(50).all()
    if not prisoners:
        return []

    p_ids = [p.id for p in prisoners]
    visit_counts = dict(
        db.query(Assignment.prisoner_id, func.count(Assignment.id))
        .filter(Assignment.prisoner_id.in_(p_ids), Assignment.status != "CANCELLED")
        .group_by(Assignment.prisoner_id)
        .all()
    )
    direct_rec_counts = dict(
        db.query(Recording.prisoner_id, func.count(Recording.id))
        .filter(
            Recording.prisoner_id.in_(p_ids),
            Recording.assignment_id.is_(None),
            Recording.consent_status == "AUTHORISED_RECORDING",
        )
        .group_by(Recording.prisoner_id)
        .all()
    )

    return [
        {
            "id": p.id,
            "prisoner_code": p.prisoner_code,
            "official_ref": p.official_ref,
            "full_name": p.full_name,
            "block_ward": p.block_ward,
            "cell_number": p.cell_number,
            "record_status": p.record_status,
            "visit_count": int(visit_counts.get(p.id, 0)) + int(direct_rec_counts.get(p.id, 0)),
        }
        for p in prisoners
    ]


@visitor_history_router.get("")
def get_visitor_and_conversation_history(
    request: Request,
    prisoner_id: str = Query(..., description="Prisoner UUID or Prisoner Code"),
    visitor_id: Optional[str] = Query(default=None, description="Optional Visitor UUID or Visitor Code filter"),
    range_preset: str = Query(default="1y"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    transcript_query: Optional[str] = Query(default=None),
    access_reason: str = Query(default="Authorised monitoring & case review", max_length=300),
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    _assert_visitor_history_role(current_user)
    clean_reason = (access_reason or "").strip() or "Authorised monitoring & case review"
    id_need = prisoner_id.strip()
    prisoner = (
        db.query(Prisoner)
        .filter(
            or_(
                Prisoner.id == id_need,
                func.lower(Prisoner.prisoner_code) == id_need.lower(),
                func.lower(Prisoner.official_ref) == id_need.lower(),
                func.lower(Prisoner.case_number) == id_need.lower(),
            )
        )
        .first()
    )
    if not prisoner:
        raise HTTPException(status_code=404, detail="Prisoner not found.")
    _assert_prison_access(current_user, prisoner.prison_id)

    filter_visitor_id: Optional[str] = None
    if visitor_id and visitor_id.strip():
        fv = (
            db.query(Visitor)
            .filter(or_(Visitor.id == visitor_id.strip(), Visitor.visitor_code == visitor_id.strip()))
            .first()
        )
        filter_visitor_id = fv.id if fv else visitor_id.strip()

    start_utc, end_utc, normalized_preset = _resolve_date_window(range_preset, start_date, end_date)

    # 1. Visit assignments for prisoner in window
    q = db.query(Assignment).filter(
        Assignment.prisoner_id == prisoner.id,
        Assignment.status != "CANCELLED",
    )
    if start_utc is not None:
        q = q.filter(Assignment.start_time >= start_utc)
    if end_utc is not None:
        q = q.filter(Assignment.start_time <= end_utc)
    assignments = q.order_by(Assignment.start_time.desc()).all()

    # 2. Direct authorised recordings tagged to this prisoner (without an assignment row)
    rec_q = db.query(Recording).filter(
        Recording.prisoner_id == prisoner.id,
        Recording.assignment_id.is_(None),
        Recording.consent_status == "AUTHORISED_RECORDING",
    )
    if start_utc is not None:
        rec_q = rec_q.filter(func.coalesce(Recording.recorded_at, Recording.created_at) >= start_utc)
    if end_utc is not None:
        rec_q = rec_q.filter(func.coalesce(Recording.recorded_at, Recording.created_at) <= end_utc)
    direct_recordings = rec_q.order_by(Recording.created_at.desc()).all()

    storage = get_storage_backend()
    needle = (transcript_query or "").strip()
    needle_lower = needle.lower()

    # Build visitor summary across the whole date window (before optional visitor_id filter)
    visitors_agg: Dict[str, Dict[str, Any]] = {}

    def _track_visitor(v_info: Dict[str, Any], has_rec: bool, v_date_iso: str) -> None:
        vid = v_info["id"]
        if vid not in visitors_agg:
            visitors_agg[vid] = {
                "visitor_id": vid,
                "visitor_code": v_info["visitor_code"],
                "full_name": v_info["full_name"],
                "relationship_type": v_info["relationship_type"],
                "visit_count": 0,
                "recording_count": 0,
                "last_visit_date": v_date_iso,
            }
        visitors_agg[vid]["visit_count"] += 1
        if has_rec:
            visitors_agg[vid]["recording_count"] += 1
        if v_date_iso > visitors_agg[vid]["last_visit_date"]:
            visitors_agg[vid]["last_visit_date"] = v_date_iso

    visit_items: List[Dict[str, Any]] = []
    transcript_matches: List[Dict[str, Any]] = []
    unique_visitor_ids: set[str] = set()
    available_recordings = 0

    for asn in assignments:
        visitor: Visitor = asn.visitor
        visitor_info = {
            "id": visitor.id,
            "visitor_code": visitor.visitor_code,
            "full_name": visitor.full_name,
            "relationship_type": visitor.relationship_type,
            "id_proof_type": visitor.id_proof_type,
        }
        visit_date_iso = as_utc(asn.start_time).isoformat()
        rec = (
            db.query(Recording)
            .filter(
                Recording.assignment_id == asn.id,
                Recording.consent_status == "AUTHORISED_RECORDING",
            )
            .order_by(Recording.created_at.desc())
            .first()
        )
        _track_visitor(visitor_info, rec is not None, visit_date_iso)

        if filter_visitor_id and visitor.id != filter_visitor_id:
            continue

        unique_visitor_ids.add(visitor.id)
        rec_payload: Optional[Dict[str, Any]] = None
        if rec:
            available_recordings += 1
            rec_payload, matches = _build_recording_payload(
                rec,
                visit_id=asn.id,
                assignment_code=asn.assignment_code,
                visit_date_iso=visit_date_iso,
                visitor_info=visitor_info,
                needle_lower=needle_lower,
                db=db,
                storage=storage,
            )
            transcript_matches.extend(matches)

        visit_items.append({
            "visit_id": asn.id,
            "assignment_code": asn.assignment_code,
            "visit_date": visit_date_iso,
            "end_time": as_utc(asn.end_time).isoformat(),
            "status": asn.status,
            "room_number": asn.room.room_number if asn.room else "—",
            "constable_name": asn.constable.full_name if asn.constable else "—",
            "is_demo_data": bool(rec.is_demo_data) if rec else ("DEMO" in asn.assignment_code),
            "visitor": visitor_info,
            "recording": rec_payload,
        })

    # Include directly uploaded authorised recordings for this prisoner
    for rec in direct_recordings:
        v_obj = db.query(Visitor).filter(Visitor.id == rec.visitor_id).first() if rec.visitor_id else None
        visitor_info = (
            {
                "id": v_obj.id,
                "visitor_code": v_obj.visitor_code,
                "full_name": v_obj.full_name,
                "relationship_type": v_obj.relationship_type,
                "id_proof_type": v_obj.id_proof_type,
            }
            if v_obj
            else {
                "id": "UNLINKED-VISITOR",
                "visitor_code": "DIRECT-AUDIO",
                "full_name": rec.participant_label or "Direct Authorised Recording",
                "relationship_type": "Recorded Audio",
                "id_proof_type": "—",
            }
        )
        rec_date_iso = as_utc(rec.recorded_at or rec.created_at).isoformat()
        if v_obj:
            _track_visitor(visitor_info, True, rec_date_iso)

        if filter_visitor_id and visitor_info["id"] != filter_visitor_id:
            continue

        if v_obj:
            unique_visitor_ids.add(v_obj.id)
        available_recordings += 1
        rec_payload, matches = _build_recording_payload(
            rec,
            visit_id=rec.id,
            assignment_code=rec.reference_code,
            visit_date_iso=rec_date_iso,
            visitor_info=visitor_info,
            needle_lower=needle_lower,
            db=db,
            storage=storage,
        )
        transcript_matches.extend(matches)
        visit_items.append({
            "visit_id": rec.id,
            "assignment_code": rec.reference_code,
            "visit_date": rec_date_iso,
            "end_time": rec_date_iso,
            "status": "RECORDED_AUDIO",
            "room_number": rec.facility_zone or "—",
            "constable_name": "Uploaded Audio",
            "is_demo_data": rec.is_demo_data,
            "visitor": visitor_info,
            "recording": rec_payload,
        })

    visit_items.sort(key=lambda item: item["visit_date"], reverse=True)
    visitors_summary = sorted(visitors_agg.values(), key=lambda x: (-x["visit_count"], x["full_name"]))

    record_audit_event(
        db,
        action="VISITOR_HISTORY_TRANSCRIPT_SEARCHED" if needle else "VISITOR_HISTORY_ACCESSED",
        resource_type="PRISONER",
        resource_id=prisoner.id,
        actor=current_user,
        details={
            "prisoner_code": prisoner.prisoner_code,
            "visitor_id": filter_visitor_id,
            "range_preset": normalized_preset,
            "transcript_query": needle or None,
            "access_reason": clean_reason,
            "actor_name": current_user.full_name,
            "total_visits": len(visit_items),
            "unique_visitors": len(unique_visitor_ids),
            "available_recordings": available_recordings,
        },
        ip_address=request.client.host if request.client else None,
    )
    db.commit()

    from app.models.entities import AuditLog

    recent_access_logs = (
        db.query(AuditLog)
        .filter(
            AuditLog.resource_type == "PRISONER",
            AuditLog.resource_id == prisoner.id,
            AuditLog.action.in_(["VISITOR_HISTORY_ACCESSED", "VISITOR_HISTORY_TRANSCRIPT_SEARCHED"]),
        )
        .order_by(AuditLog.created_at.desc())
        .limit(25)
        .all()
    )
    access_history = [
        {
            "id": lg.id,
            "actor_email": lg.actor_email,
            "actor_name": (lg.details or {}).get("actor_name") or lg.actor_email,
            "actor_role": lg.actor_role,
            "action": lg.action,
            "access_reason": (lg.details or {}).get("access_reason") or "Authorised monitoring review",
            "transcript_query": (lg.details or {}).get("transcript_query"),
            "timestamp": as_utc(lg.created_at).isoformat(),
        }
        for lg in recent_access_logs
    ]

    return {
        "prisoner": {
            "id": prisoner.id,
            "prisoner_code": prisoner.prisoner_code,
            "official_ref": prisoner.official_ref,
            "full_name": prisoner.full_name,
            "age": prisoner.age,
            "gender": prisoner.gender,
            "block_ward": prisoner.block_ward,
            "cell_number": prisoner.cell_number,
            "crime_category": prisoner.crime_category or "",
            "ipc_sections": prisoner.ipc_sections or "",
            "case_number": prisoner.case_number or prisoner.official_ref or "",
            "custody_type": prisoner.custody_type or "Under-trial",
            "risk_level": prisoner.risk_level or "STANDARD",
            "admin_notes": prisoner.admin_notes or "",
            "record_status": prisoner.record_status,
        },
        "filter": {
            "range_preset": normalized_preset,
            "visitor_id": filter_visitor_id,
            "start_utc": start_utc.isoformat() if start_utc else None,
            "end_utc": end_utc.isoformat() if end_utc else None,
            "transcript_query": needle,
            "access_reason": clean_reason,
        },
        "summary": {
            "total_visits": len(visit_items),
            "unique_visitors": len(unique_visitor_ids),
            "available_recordings": available_recordings,
            "matching_segments": len(transcript_matches),
        },
        "visitors_summary": visitors_summary,
        "visits": visit_items,
        "transcript_matches": transcript_matches,
        "access_history": access_history,
    }


@visitor_history_router.post("/seed-demo")
def trigger_visitor_history_demo(
    request: Request,
    current_user: User = Depends(require_roles(["SUPER_ADMIN", "ADMIN"])),
    db: Session = Depends(get_db),
):
    result = seed_visitor_history_demo(db, actor=current_user)
    record_audit_event(
        db,
        action="VISITOR_HISTORY_DEMO_SEEDED",
        resource_type="PRISONER",
        resource_id=result["prisoner_id"],
        actor=current_user,
        details=result,
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    return result
