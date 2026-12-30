"""High-impact operational endpoints for Karnataka Prisons workload reduction.

1. Smart Auto-Allotment ("Suggest Best Constable")
2. Visitor Gate-Pass QR Code Check-In (auto-alerts assigned constable)
3. 5-Minute "No-Ack" SLA Escalation Timer
4. Prisoner Visit Quota & Cooldown Rule Engine (legal advocate exempt)
5. 1-Tap Kannada / English Voice-to-Incident Memo (via active ASR adapter)
6. Daily Visit Register CSV & Review / Handover Bundle (printable HTML -> PDF)
7. Unified Prisoner 360° Single-Pane Dossier
"""

from __future__ import annotations

import csv
import html
import io
import os
import secrets
import tempfile
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, StreamingResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user, get_user_permissions, require_permissions, require_roles
from app.core.storage import get_storage_backend
from app.models.entities import (
    Alert,
    ApprovedContact,
    Assignment,
    AssignmentHistory,
    AuditLog,
    CellMovement,
    Detection,
    Incident,
    LiveSession,
    Notification,
    PrisonCell,
    Prisoner,
    PrisonerHistoryEvent,
    Recording,
    Role,
    TranscriptSegment,
    User,
    Visitor,
)
from app.repositories.visit_repo import VisitRepository
from app.services.asr_adapter import get_asr_adapter
from app.services.audit import record_audit_event
from app.services.call_hub import booth_hub
from app.services.visit_hub import visit_notification_hub
from app.services.prison_records import cell_occupancy_count, serialize_cell
from app.services.visit_service import VisitService, as_utc, evaluate_visit_quota, format_ist

ops_router = APIRouter(tags=["Operations · Smart Automation"])
IST = ZoneInfo("Asia/Kolkata")
ADMIN_ROLES = ["SUPER_ADMIN", "ADMIN"]
GATE_ROLES = ["SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "SUPERVISOR", "OFFICER", "CONSTABLE"]


def _rank_free_constables(
    db: Session,
    start_utc: datetime,
    duration_minutes: int,
    prisoner_block: str = "",
    exclude_assignment_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    svc = VisitService(db)
    av = svc.check_availability(start_utc, duration_minutes, exclude_assignment_id)
    if not av.free_constables:
        return []

    day_ist = start_utc.astimezone(IST).date()
    day_start = datetime.combine(day_ist, time.min, tzinfo=IST).astimezone(timezone.utc)
    day_end = (datetime.combine(day_ist, time.min, tzinfo=IST) + timedelta(days=1)).astimezone(timezone.utc)
    norm_block = (prisoner_block or "").strip().lower()

    ranked: List[Dict[str, Any]] = []
    for c in av.free_constables:
        escorts_today = (
            db.query(func.count(Assignment.id))
            .filter(
                Assignment.constable_id == c.id,
                Assignment.status != "CANCELLED",
                Assignment.start_time >= day_start,
                Assignment.start_time < day_end,
            )
            .scalar()
            or 0
        )
        last_asn = (
            db.query(Assignment)
            .filter(
                Assignment.constable_id == c.id,
                Assignment.status != "CANCELLED",
                Assignment.end_time <= start_utc,
            )
            .order_by(Assignment.end_time.desc())
            .first()
        )
        if last_asn:
            rest_minutes = max(0, int((start_utc - as_utc(last_asn.end_time)).total_seconds() // 60))
            last_block = (last_asn.prisoner.block_ward if last_asn.prisoner else "") or ""
            block_match = bool(norm_block and last_block.strip().lower() == norm_block)
        else:
            rest_minutes = 999
            block_match = False

        # Fair workload score: strongly favor fewer escorts today, then block match, then longer rest
        score = (100 - escorts_today * 20) + (15 if block_match else 0) + min(rest_minutes, 180) // 12
        reasons = [f"{escorts_today} escort(s) today"]
        if rest_minutes >= 999:
            reasons.append("fresh (no prior escort)")
        else:
            reasons.append(f"{rest_minutes}m rest gap")
        if block_match:
            reasons.append(f"familiar with {prisoner_block}")

        ranked.append({
            "constable_id": c.id,
            "constable_code": c.constable_code,
            "full_name": c.full_name,
            "badge_number": c.badge_number,
            "escorts_today": escorts_today,
            "minutes_since_last_escort": rest_minutes if rest_minutes < 999 else None,
            "block_match": block_match,
            "score": score,
            "reason": " · ".join(reasons),
        })

    ranked.sort(key=lambda r: (-r["score"], r["escorts_today"], r["constable_code"]))
    return ranked


# ==============================================================================
# 2. VISITOR GATE-PASS QR CODE CHECK-IN (Note: smart auto-allotment lives in visits_router.py /assignments/auto-recommend)
# ==============================================================================
@ops_router.post("/assignments/{assignment_id}/gate-pass")
def issue_gate_pass(
    assignment_id: str,
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    repo = VisitRepository(db)
    a = repo.get_assignment(assignment_id) or repo.get_assignment_by_code(assignment_id)
    if not a:
        raise HTTPException(status_code=404, detail="Assignment not found.")
    if a.status in ("COMPLETED", "CANCELLED"):
        raise HTTPException(status_code=400, detail=f"Cannot issue gate pass for {a.status} assignment.")
    if not a.gate_pass_token:
        a.gate_pass_token = f"GP-{secrets.token_urlsafe(12)}"
        db.commit()
        db.refresh(a)
    return {
        "assignment_id": a.id,
        "assignment_code": a.assignment_code,
        "gate_pass_token": a.gate_pass_token,
        "checkin_path": f"/gate-checkin?token={a.gate_pass_token}",
        "prisoner_code": a.prisoner.prisoner_code,
        "prisoner_name": a.prisoner.full_name,
        "visitor_name": a.visitor.full_name,
        "visitor_id_proof_type": a.visitor.id_proof_type,
        "room_number": a.room.room_number,
        "start_time": as_utc(a.start_time).isoformat(),
        "end_time": as_utc(a.end_time).isoformat(),
        "visitor_checked_in_at": as_utc(a.visitor_checked_in_at).isoformat() if a.visitor_checked_in_at else None,
    }


@ops_router.get("/gate-pass/info")
def get_gate_pass_info(
    token: str = Query(...),
    _guard: User = Depends(require_roles(GATE_ROLES)),
    db: Session = Depends(get_db),
):
    a = db.query(Assignment).filter(Assignment.gate_pass_token == token.strip()).first()
    if not a:
        raise HTTPException(status_code=404, detail="Invalid or expired gate pass token.")
    return {
        "assignment_code": a.assignment_code,
        "prisoner_code": a.prisoner.prisoner_code,
        "prisoner_name": a.prisoner.full_name,
        "visitor_name": a.visitor.full_name,
        "visitor_id_proof_type": a.visitor.id_proof_type,
        "room_number": a.room.room_number,
        "room_location": a.room.location,
        "constable_name": a.constable.full_name,
        "status": a.status,
        "start_time": as_utc(a.start_time).isoformat(),
        "end_time": as_utc(a.end_time).isoformat(),
        "visitor_checked_in_at": as_utc(a.visitor_checked_in_at).isoformat() if a.visitor_checked_in_at else None,
    }


@ops_router.post("/gate-pass/checkin")
async def gate_pass_checkin(
    token: str = Query(...),
    current_user: User = Depends(require_roles(GATE_ROLES)),
    db: Session = Depends(get_db),
):
    a = db.query(Assignment).filter(Assignment.gate_pass_token == token.strip()).first()
    if not a:
        raise HTTPException(status_code=404, detail="Invalid or expired gate pass token.")
    if a.status in ("COMPLETED", "CANCELLED"):
        raise HTTPException(status_code=400, detail=f"Visit is already {a.status}.")
    if a.visitor_checked_in_at:
        return {
            "status": "ALREADY_CHECKED_IN",
            "assignment_code": a.assignment_code,
            "visitor_checked_in_at": as_utc(a.visitor_checked_in_at).isoformat(),
        }

    now = datetime.now(timezone.utc)
    a.visitor_checked_in_at = now
    db.add(
        AssignmentHistory(
            assignment_id=a.id,
            actor_name=current_user.full_name,
            actor_role=current_user.role.code if current_user.role else "OFFICER",
            action="VISITOR_CHECKED_IN",
            old_value={"visitor_checked_in_at": None},
            new_value={"visitor_checked_in_at": now.isoformat()},
            reason="Visitor gate pass verified at entry gate.",
        )
    )
    notif = Notification(
        user_id=a.constable.user_id,
        assignment_id=a.id,
        title=f"Visitor Arrived — {a.assignment_code}",
        message=(
            f"Visitor {a.visitor.full_name} checked in at the gate. Please bring "
            f"{a.prisoner.full_name} ({a.prisoner.prisoner_code}, Block {a.prisoner.block_ward or '-'} / "
            f"Cell {a.prisoner.cell_number or '-'}) to Room {a.room.room_number} now."
        ),
    )
    db.add(notif)
    db.commit()
    db.refresh(notif)

    payload = {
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
    await visit_notification_hub.send_to_user(notif.user_id, payload)
    await booth_hub.broadcast_refresh(a.room.room_number, reason="visitor_checked_in")

    return {
        "status": "CHECKED_IN",
        "assignment_code": a.assignment_code,
        "room_number": a.room.room_number,
        "constable_notified": a.constable.full_name,
        "visitor_checked_in_at": now.isoformat(),
    }


# ==============================================================================
# 3. 5-MINUTE "NO-ACK" SLA ESCALATION TIMER
# ==============================================================================
@ops_router.get("/assignments/sla-overdue")
def list_sla_overdue(
    minutes: int = Query(default=5, ge=1, le=240),
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(minutes=minutes)
    rows = (
        db.query(Assignment)
        .filter(Assignment.status == "ASSIGNED", Assignment.updated_at <= cutoff)
        .order_by(Assignment.updated_at.asc())
        .all()
    )
    items: List[Dict[str, Any]] = []
    for a in rows:
        wait_min = int((now - as_utc(a.updated_at)).total_seconds() // 60)
        dur_min = max(5, int((as_utc(a.end_time) - as_utc(a.start_time)).total_seconds() // 60))
        candidates = _rank_free_constables(
            db, as_utc(a.start_time), dur_min, a.prisoner.block_ward or "", exclude_assignment_id=a.id
        )
        alt = next((c for c in candidates if c["constable_id"] != a.constable_id), None)
        items.append({
            "assignment_id": a.id,
            "assignment_code": a.assignment_code,
            "constable_id": a.constable_id,
            "constable_name": a.constable.full_name,
            "prisoner_name": a.prisoner.full_name,
            "room_number": a.room.room_number,
            "waiting_minutes": wait_min,
            "sla_threshold_minutes": minutes,
            "suggested_replacement": alt,
        })

    # Also detect constables arriving late (scheduled start_time passed, not yet ARRIVED_AT_ROOM)
    late_rows = (
        db.query(Assignment)
        .filter(
            Assignment.status.in_(["ASSIGNED", "ACKNOWLEDGED"]),
            Assignment.start_time <= now,
            Assignment.end_time >= now - timedelta(hours=2),
        )
        .order_by(Assignment.start_time.asc())
        .all()
    )
    late_arrivals: List[Dict[str, Any]] = []
    for a in late_rows:
        late_min = max(0, int((now - as_utc(a.start_time)).total_seconds() // 60))
        late_arrivals.append({
            "assignment_id": a.id,
            "assignment_code": a.assignment_code,
            "status": a.status,
            "constable_id": a.constable_id,
            "constable_name": a.constable.full_name,
            "prisoner_name": a.prisoner.full_name,
            "room_number": a.room.room_number,
            "late_minutes": late_min,
        })

    return {
        "threshold_minutes": minutes,
        "count": len(items),
        "overdue": items,
        "late_count": len(late_arrivals),
        "late_arrivals": late_arrivals,
    }


# ==============================================================================
# 4. PRISONER VISIT QUOTA & COOLDOWN RULE ENGINE
# ==============================================================================
@ops_router.get("/assignments/quota-check")
def check_prisoner_visit_quota(
    prisoner_id: str = Query(...),
    visitor_id: str = Query(...),
    start_time: Optional[datetime] = Query(default=None),
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    repo = VisitRepository(db)
    p = repo.get_prisoner(prisoner_id)
    v = repo.get_visitor(visitor_id)
    if not p or not v:
        raise HTTPException(status_code=404, detail="Prisoner or visitor not found.")

    ref_time = as_utc(start_time) if start_time else datetime.now(timezone.utc)
    return evaluate_visit_quota(db, p, v, ref_time)


# ==============================================================================
# 5. 1-TAP KANNADA / ENGLISH VOICE-TO-INCIDENT MEMO
# ==============================================================================
@ops_router.post("/voice-memo/transcribe")
async def transcribe_voice_memo(
    file: UploadFile = File(...),
    language: str = Form("auto"),
    _user: User = Depends(get_current_user),
):
    data = await file.read()
    if len(data) < 200:
        raise HTTPException(status_code=400, detail="Voice memo audio is too short or empty.")
    ext = Path(file.filename or "memo.webm").suffix.lower() or ".webm"
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
            tmp.write(data)
            tmp_path = Path(tmp.name)
        lang_arg = None if language in ("auto", "", "und") else language.split("-")[0]
        asr_res = await run_in_threadpool(get_asr_adapter().transcribe_file, tmp_path, lang_arg)
    finally:
        if tmp_path and tmp_path.exists():
            try:
                tmp_path.unlink()
            except Exception:
                pass

    if asr_res.status != "COMPLETED":
        return {"status": asr_res.status, "engine": asr_res.engine, "draft_text": "", "note": asr_res.note}

    draft = " ".join(s.text.strip() for s in asr_res.segments if s.text.strip())
    det_lang = next((s.detected_language for s in asr_res.segments if s.detected_language), lang_arg or "auto")
    return {
        "status": "COMPLETED",
        "engine": asr_res.engine,
        "draft_text": draft,
        "detected_language": det_lang,
        "note": "Draft memo transcribed — please review and edit before saving.",
    }


# ==============================================================================
# 6. DAILY VISIT REGISTER CSV & COURT-READY EVIDENCE BUNDLE (PRINTABLE PDF HTML)
# ==============================================================================
@ops_router.get("/reports/daily-register-export")
def export_daily_visit_register(
    date_ist: Optional[str] = Query(default=None, alias="date"),
    _admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    repo = VisitRepository(db)
    day_start = None
    day_end = None
    label = "all"
    if date_ist:
        d = date.fromisoformat(date_ist)
        ist_s = datetime.combine(d, time.min, tzinfo=IST)
        day_start = ist_s.astimezone(timezone.utc)
        day_end = (ist_s + timedelta(days=1)).astimezone(timezone.utc)
        label = date_ist
    rows = repo.list_assignments(day_start_utc=day_start, day_end_utc=day_end)

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Assignment Code", "Date/Time (IST)", "End (IST)", "Prisoner ID", "Prisoner Name",
        "Block/Cell", "Visitor ID", "Visitor Name", "Relationship", "ID Proof Type",
        "Constable ID", "Constable Name", "Badge", "Room", "Gate Check-In (IST)", "Status", "Cancel Reason",
    ])
    for a in rows:
        writer.writerow([
            a.assignment_code,
            format_ist(a.start_time),
            format_ist(a.end_time),
            a.prisoner.prisoner_code,
            a.prisoner.full_name,
            f"{a.prisoner.block_ward}/{a.prisoner.cell_number}",
            a.visitor.visitor_code,
            a.visitor.full_name,
            a.visitor.relationship_type,
            a.visitor.id_proof_type,
            a.constable.constable_code,
            a.constable.full_name,
            a.constable.badge_number,
            a.room.room_number,
            format_ist(a.visitor_checked_in_at) if a.visitor_checked_in_at else "",
            a.status,
            a.cancel_reason or "",
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename=daily_visit_register_{label}.csv"},
    )


def _render_review_handover_bundle(
    recording_id: str,
    request: Request,
    current_user: User,
    db: Session,
) -> HTMLResponse:
    allowed_roles = {
        "SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "SUPERVISOR",
        "CASE_OFFICER", "MONITORING_OFFICER", "AUDITOR", "OFFICER",
    }
    role_code = current_user.role.code if current_user.role else ""
    perms = set(current_user.role.permissions or []) if current_user.role else set()
    if "*" not in perms and role_code not in allowed_roles:
        raise HTTPException(status_code=403, detail="Role not authorised to export Review & Handover Bundles.")

    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    segs = db.query(TranscriptSegment).filter(TranscriptSegment.recording_id == rec.id).order_by(TranscriptSegment.segment_index.asc()).all()
    dets = {d.segment_id: d for d in db.query(Detection).filter(Detection.recording_id == rec.id).all()}
    flagged_dets = db.query(Detection).filter(Detection.recording_id == rec.id, Detection.category_code != "ROUTINE").order_by(Detection.start_time_sec.asc()).all()
    alerts = db.query(Alert).filter(Alert.recording_id == rec.id).order_by(Alert.created_at.asc()).all()
    incidents = db.query(Incident).filter(Incident.recording_id == rec.id).order_by(Incident.created_at.asc()).all()
    audits = db.query(AuditLog).filter(AuditLog.resource_id == rec.id).order_by(AuditLog.created_at.asc()).all()
    user_names = {u.id: u.full_name for u in db.query(User).all()}

    # Live vault integrity check
    if not rec.storage_key:
        integrity_status = "NO BINARY FILE (Metadata / Demo Transcript Only)"
        integrity_badge_color = "#B54708"
    else:
        storage = get_storage_backend()
        ok = storage.exists(rec.storage_key) and storage.verify_integrity(rec.storage_key, rec.integrity_hash_sha256)
        integrity_status = "VERIFIED — Vault bytes match stored SHA-256" if ok else "FAILED — Hash mismatch or missing vault binary"
        integrity_badge_color = "#067647" if ok else "#B42318"

    record_audit_event(
        db,
        action="EVIDENCE_BUNDLE_EXPORTED",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
        details={"reference_code": rec.reference_code, "integrity_status": integrity_status},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()

    excerpt_rows = "".join(
        f"<tr><td>{int(d.start_time_sec)}s–{int(d.end_time_sec)}s</td><td>{html.escape(d.category_name)}</td>"
        f"<td>{html.escape(d.priority)}</td><td>{html.escape(d.context_classification)}</td>"
        f"<td>“{html.escape(d.transcript_excerpt)}”</td><td>{html.escape(d.review_status)}</td></tr>"
        for d in flagged_dets
    ) or "<tr><td colspan='6'>No flagged excerpts recorded.</td></tr>"

    seg_rows = "".join(
        f"<tr><td>{int(s.start_time_sec)}s–{int(s.end_time_sec)}s</td><td>{html.escape(s.speaker_label)}</td>"
        f"<td>{html.escape(s.language_label)}</td><td>{html.escape(s.text)}</td>"
        f"<td>{html.escape(dets[s.id].category_name if s.id in dets else 'Normal')}</td>"
        f"<td>{html.escape(dets[s.id].context_classification if s.id in dets else 'ROUTINE_CONTEXT')}</td></tr>"
        for s in segs
    ) or "<tr><td colspan='6'>No transcript segments recorded.</td></tr>"

    alert_rows = "".join(
        f"<tr><td>{html.escape(a.alert_code)}</td><td>{html.escape(a.priority)}</td><td>{html.escape(a.status)}</td>"
        f"<td>{html.escape(a.excerpt)}</td><td>{html.escape(a.officer_remarks or '—')}</td></tr>"
        for a in alerts
    ) or "<tr><td colspan='5'>No alerts generated.</td></tr>"

    inc_rows_list = []
    for inc in incidents:
        esc_info = (
            f"{html.escape(user_names.get(inc.escalated_by_id, inc.escalated_by_id))} ({html.escape(format_ist(inc.escalated_at))})"
            if inc.escalated_by_id and inc.escalated_at
            else "—"
        )
        cls_info = (
            f"{html.escape(user_names.get(inc.closure_approved_by_id, inc.closure_approved_by_id))} ({html.escape(format_ist(inc.closure_approved_at))})"
            if inc.closure_approved_by_id and inc.closure_approved_at
            else "—"
        )
        hist_html = "<br/>".join(
            f"<span style='font-size:11px'>{html.escape(str(h.get('timestamp', '')))} · <strong>{html.escape(str(h.get('actor', '')))}</strong> [{html.escape(str(h.get('action', '')))}]: {html.escape(str(h.get('note', '')))}</span>"
            for h in (inc.review_history or [])
        ) or "—"
        inc_rows_list.append(
            f"<tr><td>{html.escape(inc.reference_code)}</td><td>{html.escape(inc.status)}</td>"
            f"<td>{esc_info}</td><td>{cls_info}</td><td>{hist_html}</td></tr>"
        )
    inc_rows = "".join(inc_rows_list) or "<tr><td colspan='5'>No linked incidents or escalation reviews.</td></tr>"

    audit_rows = "".join(
        f"<tr><td>{html.escape(format_ist(l.created_at))}</td><td>{html.escape(l.actor_email)}</td>"
        f"<td>{html.escape(l.actor_role)}</td><td>{html.escape(l.action)}</td></tr>"
        for l in audits
    ) or "<tr><td colspan='4'>No audit events recorded.</td></tr>"

    now_ist = format_ist(datetime.now(timezone.utc))
    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Review &amp; Handover Bundle — {html.escape(rec.reference_code)}</title>
<style>
  body {{ font-family: Arial, 'Noto Sans Kannada', sans-serif; color: #141619; margin: 28px; font-size: 12px; }}
  h1 {{ margin: 0 0 4px; font-size: 20px; }} h2 {{ margin: 20px 0 8px; font-size: 14px; border-bottom: 1px solid #ccc; padding-bottom: 4px; }}
  .meta td {{ padding: 4px 10px 4px 0; }}
  .box {{ border: 1px solid #D4D4CC; background: #FAFAF8; padding: 10px 12px; margin: 10px 0; }}
  table {{ width: 100%; border-collapse: collapse; margin-top: 6px; }}
  th, td {{ border: 1px solid #ccc; padding: 6px; text-align: left; vertical-align: top; }}
  th {{ background: #F0EFEA; }}
  .btn {{ background: #141619; color: #fff; border: 0; padding: 8px 14px; cursor: pointer; margin-bottom: 14px; }}
  @media print {{ .no-print {{ display: none; }} }}
</style></head><body>
<button class="btn no-print" onclick="window.print()">Print / Save Review Bundle (PDF)</button>
<h1>PRISON360 — Review &amp; Handover Bundle</h1>
<p><strong>Internal Officer Review &amp; Supervisor Handover Bundle</strong> · Generated {html.escape(now_ist)} by {html.escape(current_user.full_name)} ({html.escape(role_code)})</p>
<div class="box">
  <strong>Scope &amp; Integrity Limits Notice:</strong> This bundle is an internal operational review and handover package, <em>not</em> a legally validated court-admissible bundle. Formal judicial chain-of-custody certification must follow agency legal procedures. SHA-256 verification confirms stored file bytes did not change after ingestion into the PRISON360 vault; it does not independently prove pre-upload recording origin or speaker identity.
</div>
<h2>1. Recording Reference &amp; Integrity Verification</h2>
<table class="meta">
  <tr><td><strong>Recording Reference:</strong> {html.escape(rec.reference_code)}</td><td><strong>Title:</strong> {html.escape(rec.title)}</td></tr>
  <tr><td><strong>File:</strong> {html.escape(rec.original_filename)}</td><td><strong>Duration / Retention:</strong> {rec.duration_seconds:.1f}s · {int(rec.retention_days or 365)} days retention</td></tr>
  <tr><td><strong>Stored SHA-256:</strong> <code>{html.escape(rec.integrity_hash_sha256)}</code></td><td><strong>ASR Engine:</strong> {html.escape(rec.asr_engine_used or 'N/A')}</td></tr>
  <tr><td colspan="2"><strong>Live Integrity Check Result ({html.escape(now_ist)}):</strong> <span style="color:{integrity_badge_color};font-weight:bold;">{html.escape(integrity_status)}</span></td></tr>
</table>
<h2>2. Relevant Flagged Excerpts</h2>
<table><tr><th>Timestamp</th><th>Category</th><th>Priority</th><th>Context</th><th>Excerpt</th><th>Review Status</th></tr>{excerpt_rows}</table>
<h2>3. Officer Alert Review Decisions</h2>
<table><tr><th>Alert Code</th><th>Priority</th><th>Status</th><th>Excerpt</th><th>Officer Remarks</th></tr>{alert_rows}</table>
<h2>4. Case &amp; Escalation Review History (Dual Sign-Off Trace)</h2>
<table><tr><th>Case Ref</th><th>Current Status</th><th>Escalated By</th><th>Second-Officer Closure</th><th>Chronological Decisions &amp; Timestamps</th></tr>{inc_rows}</table>
<h2>5. Full Timestamped Transcript</h2>
<table><tr><th>Time</th><th>Speaker</th><th>Language</th><th>Original Text</th><th>Category</th><th>Context</th></tr>{seg_rows}</table>
<h2>6. Recording Audit Log</h2>
<table><tr><th>Timestamp (IST)</th><th>Actor</th><th>Role</th><th>Action</th></tr>{audit_rows}</table>
</body></html>"""
    return HTMLResponse(content=page)


@ops_router.get("/reports/review-bundle/{recording_id}", response_class=HTMLResponse)
def review_handover_bundle_html(
    recording_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    return _render_review_handover_bundle(recording_id, request, current_user, db)


@ops_router.get("/reports/court-bundle/{recording_id}", response_class=HTMLResponse)
def court_evidence_bundle_html(
    recording_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    return _render_review_handover_bundle(recording_id, request, current_user, db)


# ==============================================================================
# 7. UNIFIED PRISONER 360° DOSSIER
# ==============================================================================
@ops_router.get("/prisoners/{prisoner_id}/360")
def prisoner_360_dossier(
    prisoner_id: str,
    current_user: User = Depends(require_permissions("prisoners:view")),
    db: Session = Depends(get_db),
):
    p = (
        db.query(Prisoner)
        .filter((Prisoner.id == prisoner_id) | (Prisoner.prisoner_code == prisoner_id))
        .first()
    )
    if not p:
        raise HTTPException(status_code=404, detail="Prisoner not found.")

    perms = get_user_permissions(current_user)
    is_global_admin = "*" in perms
    if not is_global_admin and current_user.prison_id and current_user.prison_id != p.prison_id:
        raise HTTPException(
            status_code=403,
            detail="Access denied: this record belongs to a different prison facility.",
        )

    can_manage_prisoner = is_global_admin or "prisoners:manage" in perms
    can_view_contacts = is_global_admin or "contacts:view" in perms or "prisoners:manage" in perms
    can_view_calls = is_global_admin or "recordings:view" in perms or "live:monitor" in perms
    can_view_reviews = is_global_admin or "alerts:view" in perms or "incidents:view" in perms or "recordings:view" in perms

    current_cell_obj = db.query(PrisonCell).filter(PrisonCell.id == p.cell_id).first() if p.cell_id else None
    current_cell_data = serialize_cell(db, current_cell_obj).model_dump(mode="json") if current_cell_obj else None

    available_cells = []
    if can_manage_prisoner:
        cells = (
            db.query(PrisonCell)
            .filter(PrisonCell.prison_id == p.prison_id, PrisonCell.is_active == True)  # noqa: E712
            .order_by(PrisonCell.block_ward.asc(), PrisonCell.cell_number.asc())
            .all()
        )
        available_cells = [serialize_cell(db, c).model_dump(mode="json") for c in cells]

    movements = (
        db.query(CellMovement)
        .filter(CellMovement.prisoner_id == p.id)
        .order_by(CellMovement.moved_at.desc(), CellMovement.created_at.desc())
        .all()
    )

    contacts = (
        db.query(ApprovedContact)
        .filter(ApprovedContact.prisoner_id == p.id)
        .order_by(ApprovedContact.created_at.desc())
        .all()
        if can_view_contacts
        else []
    )
    visits = db.query(Assignment).filter(Assignment.prisoner_id == p.id).order_by(Assignment.start_time.desc()).all()

    calls = (
        db.query(LiveSession)
        .filter(LiveSession.prisoner_id == p.id)
        .order_by(LiveSession.started_at.desc())
        .all()
        if can_view_calls
        else []
    )
    recordings = (
        db.query(Recording)
        .filter(Recording.prisoner_id == p.id)
        .order_by(Recording.created_at.desc())
        .all()
        if can_view_calls
        else []
    )

    rec_ids = [r.id for r in recordings]
    sess_ids = [s.id for s in calls]
    if can_view_reviews and (rec_ids or sess_ids):
        alert_clauses = []
        inc_clauses = []
        if rec_ids:
            alert_clauses.append(Alert.recording_id.in_(rec_ids))
            inc_clauses.append(Incident.recording_id.in_(rec_ids))
        if sess_ids:
            alert_clauses.append(Alert.live_session_id.in_(sess_ids))
            inc_clauses.append(Incident.live_session_id.in_(sess_ids))
        alerts = db.query(Alert).filter(or_(*alert_clauses)).order_by(Alert.created_at.desc()).all()
        incidents = db.query(Incident).filter(or_(*inc_clauses)).order_by(Incident.created_at.desc()).all()
    else:
        alerts = []
        incidents = []

    history = (
        db.query(PrisonerHistoryEvent)
        .filter(PrisonerHistoryEvent.prisoner_id == p.id)
        .order_by(PrisonerHistoryEvent.created_at.desc())
        .limit(60)
        .all()
    )

    approver_options = []
    if can_manage_prisoner:
        staff = (
            db.query(User)
            .join(Role, User.role_id == Role.id)
            .filter(User.is_active == True, Role.code.in_(["SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "SUPERVISOR", "RECORDS_OFFICER"]))  # noqa: E712
            .order_by(User.full_name.asc())
            .all()
        )
        approver_options = [
            {"id": u.id, "full_name": u.full_name, "role_code": u.role.code if u.role else ""}
            for u in staff
        ]

    return {
        "prisoner": {
            "id": p.id,
            "prisoner_code": p.prisoner_code,
            "official_ref": p.official_ref,
            "full_name": p.full_name,
            "prison_id": p.prison_id,
            "prison_name": p.prison.name if p.prison else "",
            "prison_code": p.prison.code if p.prison else "",
            "photo_url": p.photo_url,
            "age": p.age,
            "gender": p.gender,
            "cell_id": p.cell_id,
            "block_ward": p.block_ward,
            "cell_number": p.cell_number,
            "cell_capacity": current_cell_obj.capacity if current_cell_obj else None,
            "cell_occupancy": cell_occupancy_count(db, current_cell_obj.id) if current_cell_obj else 0,
            "crime_category": p.crime_category or "",
            "ipc_sections": p.ipc_sections or "",
            "case_number": p.case_number or p.official_ref or "",
            "custody_type": p.custody_type or "Under-trial",
            "risk_level": p.risk_level or "STANDARD",
            "admission_date": p.admission_date,
            "record_status": p.record_status,
            "calling_allowed": p.calling_allowed,
            "is_active": p.is_active,
            "admin_notes": p.admin_notes,
        },
        "permissions": {
            "can_manage_prisoner": can_manage_prisoner,
            "can_view_contacts": can_view_contacts,
            "can_view_calls": can_view_calls,
            "can_view_reviews": can_view_reviews,
        },
        "cell": current_cell_data,
        "available_cells": available_cells,
        "approving_officers": approver_options,
        "movements": [
            {
                "id": m.id,
                "from_cell_id": m.from_cell_id,
                "from_block_ward": m.from_block_ward,
                "from_cell_number": m.from_cell_number,
                "to_cell_id": m.to_cell_id,
                "to_block_ward": m.to_block_ward,
                "to_cell_number": m.to_cell_number,
                "moved_at": as_utc(m.moved_at).isoformat(),
                "reason": m.reason,
                "approving_officer_id": m.approving_officer_id,
                "approving_officer_name": m.approving_officer_name,
                "recorded_by_email": m.recorded_by_email,
                "created_at": as_utc(m.created_at).isoformat(),
            }
            for m in movements
        ],
        "contacts": [
            {
                "id": c.id,
                "contact_name": c.contact_name,
                "relationship_type": c.relationship_type,
                "approval_status": c.approval_status,
                "is_legal_privileged": c.is_legal_privileged,
            }
            for c in contacts
        ],
        "visits": [
            {
                "id": a.id,
                "assignment_code": a.assignment_code,
                "visitor_name": a.visitor.full_name,
                "visitor_relationship": a.visitor.relationship_type,
                "constable_name": a.constable.full_name,
                "constable_badge": a.constable.badge_number,
                "room_number": a.room.room_number,
                "start_time": as_utc(a.start_time).isoformat(),
                "end_time": as_utc(a.end_time).isoformat(),
                "status": a.status,
                "visitor_checked_in_at": as_utc(a.visitor_checked_in_at).isoformat() if a.visitor_checked_in_at else None,
            }
            for a in visits
        ],
        "calls": [
            {
                "id": s.id,
                "session_code": s.session_code,
                "status": s.status,
                "duration_seconds": s.duration_seconds,
                "chunks_received": s.chunks_received,
                "started_at": as_utc(s.started_at).isoformat(),
                "ended_at": as_utc(s.ended_at).isoformat() if s.ended_at else None,
            }
            for s in calls
        ],
        "recordings": [
            {
                "id": r.id,
                "reference_code": r.reference_code,
                "title": r.title,
                "duration_seconds": r.duration_seconds,
                "processing_status": r.processing_status,
                "integrity_hash_sha256": r.integrity_hash_sha256,
                "created_at": as_utc(r.created_at).isoformat(),
            }
            for r in recordings
        ],
        "alerts": [
            {
                "id": al.id,
                "alert_code": al.alert_code,
                "priority": al.priority,
                "status": al.status,
                "category_name": al.category_name,
                "excerpt": al.excerpt,
                "created_at": as_utc(al.created_at).isoformat(),
            }
            for al in alerts
        ],
        "incidents": [
            {
                "id": inc.id,
                "reference_code": inc.reference_code,
                "title": inc.title,
                "priority": inc.priority,
                "status": inc.status,
                "created_at": as_utc(inc.created_at).isoformat(),
            }
            for inc in incidents
        ],
        "history": [
            {
                "id": h.id,
                "event_type": h.event_type,
                "summary": h.summary,
                "actor_email": h.actor_email,
                "created_at": as_utc(h.created_at).isoformat(),
            }
            for h in history
        ],
    }

