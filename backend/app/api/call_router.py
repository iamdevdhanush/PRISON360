"""Live 2-phone WebRTC visit call signaling & real-time AI analysis router."""

from __future__ import annotations

import io
import json
import tempfile
import wave
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import jwt
from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import SessionLocal, get_db
from app.core.security import decode_access_token, oauth2_scheme, require_roles
from app.core.storage import get_storage_backend
from app.models.entities import (
    Alert,
    Assignment,
    AssignmentHistory,
    Detection,
    LiveSession,
    Notification,
    Recording,
    Role,
    Room,
    SystemSetting,
    TranscriptSegment,
    User,
)
from app.repositories.visit_repo import ACTIVE_ASSIGNMENT_STATUSES, VisitRepository
from app.services.asr_adapter import get_asr_adapter
from app.services.audio_utils import inspect_audio_metadata
from app.services.call_hub import booth_hub, call_hub
from app.services.live_hub import alert_hub
from app.services.pipeline import analyze_and_persist_segment
from app.services.visit_hub import visit_notification_hub
from app.services.visit_service import as_utc, is_legal_advocate_visitor

call_router = APIRouter(tags=["Live Visit Call (WebRTC)"])
call_ws_router = APIRouter(tags=["Live Visit Call WS"])

ADMIN_ROLES = ["SUPER_ADMIN", "ADMIN"]
VALID_CALL_ROLES = {"prisoner", "visitor", "monitor"}
CALL_TOKEN_TYPE = "visit_call"


class CallTextAnalyzeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    speaker_role: str = Field(default="prisoner")
    start_time_sec: float = 0.0
    end_time_sec: float = 5.0
    language: str = "auto"


def _create_call_token(assignment_id: str, role: str, hours: int = 12) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "typ": CALL_TOKEN_TYPE,
        "aid": assignment_id,
        "role": role,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=hours)).timestamp()),
    }
    return jwt.encode(payload, settings.secret_key, algorithm=settings.jwt_algorithm)


def _decode_call_token(token: str, expected_assignment_id: str) -> Dict[str, Any]:
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[settings.jwt_algorithm])
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired call token.") from exc

    if payload.get("typ") == CALL_TOKEN_TYPE:
        if payload.get("aid") != expected_assignment_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Call token does not match this visit.")
        role = payload.get("role")
        if role not in VALID_CALL_ROLES:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid call role.")
        return {"kind": "call", "role": role, "assignment_id": expected_assignment_id}

    # Not a call token; try regular staff JWT (restricted to ADMIN/SUPER_ADMIN)
    return {"kind": "user", "sub": payload.get("sub")}


def _authorize_call_access(
    assignment_id: str,
    db: Session,
    bearer_token: Optional[str] = None,
    query_token: Optional[str] = None,
    require_speaker_or_admin: bool = False,
) -> Dict[str, Any]:
    raw_token = bearer_token or query_token
    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication or call token required.")

    decoded = _decode_call_token(raw_token, assignment_id)
    if decoded["kind"] == "call":
        if require_speaker_or_admin and decoded["role"] not in ("prisoner", "visitor"):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Monitor token cannot submit audio.")
        return decoded

    user_id = decoded.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed token.")
    user = db.query(User).filter(User.id == user_id).first()
    if not user or not user.is_active or not user.role or user.role.code.upper() not in ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access or valid call token required.")
    return {"kind": "admin", "role": "monitor", "user": user}


def _resolve_assignment(db: Session, assignment_id: str) -> Assignment:
    repo = VisitRepository(db)
    a = repo.get_assignment(assignment_id) or repo.get_assignment_by_code(assignment_id)
    if not a:
        raise HTTPException(status_code=404, detail="Visit assignment not found.")
    return a


def _call_legal_policy(db: Session, assignment: Assignment) -> tuple[bool, bool]:
    """Return (is_legal_visit, monitoring_allowed) based on prison policy SystemSetting."""
    is_legal = is_legal_advocate_visitor(assignment.visitor)
    if not is_legal:
        return False, True
    setting = db.query(SystemSetting).filter(SystemSetting.key == "legal_visit_policy").first()
    policy_val = (setting.value or {}) if setting else {}
    return True, bool(policy_val.get("allow_monitoring") is True)


def _call_spool_path(session_id: str) -> Path:
    spool_dir = Path(get_settings().local_storage_path) / "call_spools"
    spool_dir.mkdir(parents=True, exist_ok=True)
    return spool_dir / f"{session_id}.pcm"


def _decode_audio_to_pcm16(audio_path: Path) -> bytes:
    """Decode WAV/WebM/MP3/M4A/OGG audio into 16kHz mono signed 16-bit PCM frames."""
    try:
        import av

        resampler = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=16000)
        pcm_parts: List[bytes] = []
        with av.open(str(audio_path)) as container:
            stream = next((s for s in container.streams if s.type == "audio"), None)
            if stream is None:
                return b""
            for frame in container.decode(stream):
                for out_f in resampler.resample(frame):
                    pcm_parts.append(out_f.to_ndarray().tobytes())
        for out_f in resampler.resample(None):
            pcm_parts.append(out_f.to_ndarray().tobytes())
        return b"".join(pcm_parts)
    except Exception:
        if audio_path.suffix.lower() == ".wav":
            try:
                with wave.open(str(audio_path), "rb") as wf:
                    if wf.getsampwidth() == 2 and wf.getnchannels() == 1 and wf.getframerate() == 16000:
                        return wf.readframes(wf.getnframes())
            except Exception:
                pass
        return b""


def _finalize_call_recording(db: Session, a: Assignment, session: Optional[LiveSession]) -> Optional[Recording]:
    """Assemble spooled call PCM into an encrypted vault WAV Recording for replay."""
    if not session:
        return None
    _is_legal, monitoring_allowed = _call_legal_policy(db, a)
    if not monitoring_allowed:
        return None

    existing = (
        db.query(Recording)
        .filter(Recording.assignment_id == a.id, Recording.storage_key != "")
        .order_by(Recording.created_at.desc())
        .first()
    )
    if existing:
        return existing

    spool = _call_spool_path(session.id)
    if not spool.exists() or spool.stat().st_size < 640:
        return None

    pcm = spool.read_bytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(pcm)
    wav_bytes = buf.getvalue()

    storage = get_storage_backend()
    filename = f"{session.session_code}.wav"
    storage_key, sha256_hex, size_bytes = storage.save_bytes(wav_bytes, filename)
    saved_path = storage.get_path(storage_key)
    duration_sec, sample_rate, channels, peaks = inspect_audio_metadata(saved_path)
    if duration_sec <= 0.0:
        duration_sec = round(len(pcm) / float(16000 * 2), 2)

    langs = [
        r[0]
        for r in db.query(TranscriptSegment.language_code)
        .filter(TranscriptSegment.live_session_id == session.id)
        .distinct()
        .all()
        if r[0]
    ]
    rec = db.query(Recording).filter(Recording.assignment_id == a.id).order_by(Recording.created_at.desc()).first()
    if not rec:
        rec = Recording(
            reference_code=f"REC-{session.session_code}",
            title=f"Booth Call {a.assignment_code} — {a.prisoner.full_name} & {a.visitor.full_name}",
            original_filename=filename,
            storage_key=storage_key,
            file_size_bytes=size_bytes,
            duration_seconds=duration_sec,
            sample_rate=sample_rate or 16000,
            channels=channels or 1,
            integrity_hash_sha256=sha256_hex,
            facility_zone=f"Room {a.room.room_number} ({a.room.location})",
            prison_id=a.prisoner.prison_id if a.prisoner else None,
            prisoner_id=a.prisoner_id,
            visitor_id=a.visitor_id,
            assignment_id=a.id,
            participant_label=f"{a.prisoner.full_name} & {a.visitor.full_name}",
            consent_status="AUTHORISED_RECORDING",
            processing_status="COMPLETED",
            processing_progress=100,
            processing_stage="COMPLETED",
            asr_engine_used=get_asr_adapter().status_info().get("provider", "live"),
            detected_languages=langs,
            waveform_peaks=peaks,
            uploaded_by_id=session.operator_id or a.created_by_id,
        )
        db.add(rec)
        db.flush()
    else:
        rec.storage_key = storage_key
        rec.file_size_bytes = size_bytes
        rec.duration_seconds = duration_sec
        rec.integrity_hash_sha256 = sha256_hex
        rec.waveform_peaks = peaks
        rec.detected_languages = langs or rec.detected_languages
        rec.processing_status = "COMPLETED"
        rec.processing_progress = 100
        rec.processing_stage = "COMPLETED"

    db.query(TranscriptSegment).filter(
        TranscriptSegment.live_session_id == session.id, TranscriptSegment.recording_id.is_(None)
    ).update({"recording_id": rec.id}, synchronize_session=False)
    db.query(Detection).filter(
        Detection.live_session_id == session.id, Detection.recording_id.is_(None)
    ).update({"recording_id": rec.id}, synchronize_session=False)
    db.query(Alert).filter(
        Alert.live_session_id == session.id, Alert.recording_id.is_(None)
    ).update({"recording_id": rec.id}, synchronize_session=False)
    db.commit()
    db.refresh(rec)

    try:
        spool.unlink()
    except Exception:
        pass
    return rec


def _attach_late_session_items_to_recording(db: Session, session: LiveSession, assignment_id: str) -> None:
    """Attach any in-flight chunk/text rows that finished AFTER /stop already finalized the Recording."""
    rec = db.query(Recording).filter(Recording.assignment_id == assignment_id).order_by(Recording.created_at.desc()).first()
    if not rec:
        return
    u_seg = db.query(TranscriptSegment).filter(
        TranscriptSegment.live_session_id == session.id, TranscriptSegment.recording_id.is_(None)
    ).update({"recording_id": rec.id}, synchronize_session=False)
    u_det = db.query(Detection).filter(
        Detection.live_session_id == session.id, Detection.recording_id.is_(None)
    ).update({"recording_id": rec.id}, synchronize_session=False)
    u_al = db.query(Alert).filter(
        Alert.live_session_id == session.id, Alert.recording_id.is_(None)
    ).update({"recording_id": rec.id}, synchronize_session=False)
    if u_seg or u_det or u_al:
        db.flush()
        langs = sorted({
            r[0]
            for r in db.query(TranscriptSegment.language_code)
            .filter(TranscriptSegment.recording_id == rec.id)
            .all()
            if r[0]
        })
        if langs:
            rec.detected_languages = langs
        db.commit()


def _reassignment_notice_for(db: Session, assignment_id: str) -> Optional[str]:
    latest = (
        db.query(AssignmentHistory)
        .filter(AssignmentHistory.assignment_id == assignment_id, AssignmentHistory.action == "REASSIGNED")
        .order_by(AssignmentHistory.created_at.desc())
        .first()
    )
    if not latest:
        return None
    old_v = latest.old_value or {}
    new_v = latest.new_value or {}
    changes: List[str] = []
    old_room = old_v.get("room_number") or old_v.get("room")
    new_room = new_v.get("room_number") or new_v.get("room")
    if old_room != new_room and new_room:
        changes.append(f"Room changed from {old_room or 'previous'} to {new_room}")
    old_con = old_v.get("constable_name") or old_v.get("constable")
    new_con = new_v.get("constable_name") or new_v.get("constable")
    if old_con != new_con and new_con:
        changes.append(f"Constable changed from {old_con or 'previous'} to {new_con}")
    reason = f" ({latest.reason})" if latest.reason else ""
    return ("; ".join(changes) + reason) if changes else (latest.reason or "Visit assignment was updated.")


def _get_or_create_call_session(db: Session, assignment: Assignment, operator_id: Optional[str] = None) -> LiveSession:
    session_code = f"CALL-{assignment.assignment_code}"
    session = db.query(LiveSession).filter(LiveSession.session_code == session_code).first()
    if session:
        if session.status == "STOPPED":
            session.status = "WAITING"
            db.commit()
            db.refresh(session)
        return session

    session = LiveSession(
        session_code=session_code,
        prison_id=assignment.prisoner.prison_id if assignment.prisoner else None,
        prisoner_id=assignment.prisoner_id,
        visitor_id=assignment.visitor_id,
        assignment_id=assignment.id,
        operator_id=operator_id or assignment.created_by_id,
        status="WAITING",
        consent_confirmed=True,
        notes=f"2-phone live WebRTC visit call for assignment {assignment.assignment_code} (Room {assignment.room.room_number}).",
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return session


def _serialize_item(
    seg: TranscriptSegment,
    det: Optional[Detection],
    alert: Optional[Alert],
    engine: str,
    session_code: Optional[str] = None,
) -> Dict[str, Any]:
    return {
        "segment": {
            "id": seg.id,
            "segment_index": seg.segment_index,
            "start_time_sec": seg.start_time_sec,
            "end_time_sec": seg.end_time_sec,
            "speaker_label": seg.speaker_label,
            "speaker_uncertainty": seg.speaker_uncertainty,
            "language_code": seg.language_code,
            "language_label": seg.language_label,
            "text_mode": seg.text_mode,
            "text": seg.text,
            "translated_text": seg.translated_text,
            "asr_confidence": seg.asr_confidence,
            "is_flagged": seg.is_flagged,
            "created_at": as_utc(seg.created_at).isoformat(),
        },
        "detection": {
            "id": det.id,
            "category_code": det.category_code,
            "category_name": det.category_name,
            "priority": det.priority,
            "context_classification": det.context_classification,
            "confidence": det.confidence,
            "evidence_strength": det.evidence_strength,
            "explanation": det.explanation,
            "matched_signals": list(det.matched_signals or []),
            "review_status": det.review_status,
        }
        if det
        else None,
        "alert": {
            "id": alert.id,
            "alert_code": alert.alert_code,
            "recording_id": alert.recording_id,
            "live_session_id": alert.live_session_id,
            "conversation_id": alert.recording_id or alert.live_session_id,
            "call_id": session_code,
            "category_code": alert.category_code,
            "category_name": alert.category_name,
            "priority": alert.priority,
            "status": alert.status,
            "summary": alert.summary,
            "excerpt": alert.excerpt,
            "ai_explanation": det.explanation if det else "",
            "surrounding_context": det.surrounding_context if det else "",
            "timestamp_sec": alert.timestamp_sec,
            "created_at": as_utc(alert.created_at).isoformat(),
        }
        if alert
        else None,
        "engine": engine,
    }


def _speaker_label_for(role: str) -> str:
    return "Prisoner (Mobile 1)" if role == "prisoner" else "Visitor (Mobile 2)"


def _recent_session_context(db: Session, session_id: str, limit: int = 2) -> str:
    rows = (
        db.query(TranscriptSegment.text)
        .filter(TranscriptSegment.live_session_id == session_id)
        .order_by(TranscriptSegment.segment_index.desc())
        .limit(limit)
        .all()
    )
    texts = [r[0].strip() for r in reversed(rows) if r[0] and r[0].strip()]
    return " | ".join(texts)


def _asr_engine_label(asr_info: Optional[Dict[str, Any]] = None, fallback: str = "asr") -> str:
    if asr_info is not None:
        info = asr_info
    else:
        adapter = get_asr_adapter()
        status_fn = getattr(adapter, "status_info", None)
        if not callable(status_fn):
            return fallback
        info = status_fn()
    provider = info.get("provider") or fallback
    model = info.get("model_size")
    mode = info.get("mode")
    if model and mode:
        return f"{provider} ({model} · {mode})"
    if model:
        return f"{provider} ({model})"
    return str(provider)


def _merge_short_chunk_segments(segments: List[Any], max_span_sec: float = 12.0) -> List[Any]:
    """Merge fragmented word-pause splits inside a single short live call chunk when language matches."""
    if len(segments) <= 1:
        return segments
    merged: List[Any] = [segments[0]]
    for seg in segments[1:]:
        prev = merged[-1]
        same_lang = (prev.detected_language or "und") == (seg.detected_language or "und")
        span = float(seg.end_time_sec) - float(prev.start_time_sec)
        if same_lang and span <= max_span_sec and (len(prev.text) + len(seg.text)) <= 280:
            prev.text = f"{prev.text.strip()} {seg.text.strip()}".strip()
            prev.end_time_sec = max(float(prev.end_time_sec), float(seg.end_time_sec))
            if prev.confidence is not None and seg.confidence is not None:
                prev.confidence = round((float(prev.confidence) + float(seg.confidence)) / 2.0, 2)
        else:
            merged.append(seg)
    return merged


# ==============================================================================
# ADMIN: GENERATE SECURE JOIN LINKS FOR PRISONER & VISITOR PHONES
# ==============================================================================
@call_router.post("/calls/{assignment_id}/join-links")
async def create_call_join_links(
    assignment_id: str,
    admin: User = Depends(require_roles(ADMIN_ROLES)),
    db: Session = Depends(get_db),
):
    a = _resolve_assignment(db, assignment_id)
    is_legal, monitoring_allowed = _call_legal_policy(db, a)
    session = _get_or_create_call_session(db, a, operator_id=admin.id) if monitoring_allowed else None
    prisoner_token = _create_call_token(a.id, "prisoner")
    visitor_token = _create_call_token(a.id, "visitor")
    asr_info = get_asr_adapter().status_info()
    if a.room:
        await booth_hub.broadcast_refresh(a.room.room_number, reason="join_links_opened")
    return {
        "assignment_id": a.id,
        "assignment_code": a.assignment_code,
        "room_number": a.room.room_number if a.room else "",
        "is_legal_visit": is_legal,
        "monitoring_allowed": monitoring_allowed,
        "live_session_id": session.id if session else None,
        "session_code": session.session_code if session else f"CALL-{a.assignment_code}",
        "prisoner_token": prisoner_token,
        "visitor_token": visitor_token,
        "prisoner_path": f"/call/{a.id}?role=prisoner&token={prisoner_token}",
        "visitor_path": f"/call/{a.id}?role=visitor&token={visitor_token}",
        "kiosk_prisoner_path": f"/booth/{a.room.room_number}/prisoner" if a.room else None,
        "kiosk_visitor_path": f"/booth/{a.room.room_number}/visitor" if a.room else None,
        "ice_servers": get_settings().ice_server_list(),
        "asr_engine": asr_info,
    }


@call_router.get("/calls/booth/{room_code}/active")
def get_booth_kiosk_active_visit(
    room_code: str,
    role: str = Query(default="prisoner"),
    db: Session = Depends(get_db),
):
    """Fixed Booth Kiosk lookup: returns the current active assignment + scoped call token for a physical booth room."""
    clean_role = role.strip().lower()
    if clean_role not in ("prisoner", "visitor"):
        raise HTTPException(status_code=400, detail="Booth role must be 'prisoner' or 'visitor'.")

    needle = room_code.strip()
    room = (
        db.query(Room)
        .filter(
            Room.is_active == True,  # noqa: E712
            or_(func.lower(Room.room_number) == needle.lower(), Room.id == needle),
        )
        .first()
    )
    if not room:
        raise HTTPException(status_code=404, detail=f"Booth room '{room_code}' not found or inactive.")

    now_utc = datetime.now(timezone.utc)
    cutoff_past = now_utc - timedelta(minutes=30)
    candidates = (
        db.query(Assignment)
        .filter(
            Assignment.room_id == room.id,
            Assignment.status.in_(ACTIVE_ASSIGNMENT_STATUSES),
            Assignment.end_time >= cutoff_past,
        )
        .order_by(Assignment.start_time.asc())
        .all()
    )

    # Prefer arrived/checked-in visits first, then earliest upcoming/current slot whose session is not STOPPED
    def _rank_key(a: Assignment) -> tuple[int, int, float]:
        arrived_rank = 0 if a.status == "ARRIVED_AT_ROOM" else (1 if a.visitor_checked_in_at else 2)
        in_window = 0 if as_utc(a.start_time) <= (now_utc + timedelta(minutes=30)) else 1
        return (arrived_rank, in_window, as_utc(a.start_time).timestamp())

    ordered = sorted(candidates, key=_rank_key)
    chosen: Optional[Assignment] = None
    for cand in ordered:
        sess = (
            db.query(LiveSession)
            .filter(LiveSession.session_code == f"CALL-{cand.assignment_code}")
            .first()
        )
        if sess and sess.status == "STOPPED":
            continue
        chosen = cand
        break

    if not chosen:
        return {
            "active": False,
            "role": clean_role,
            "room": {
                "id": room.id,
                "room_number": room.room_number,
                "location": room.location,
            },
            "assignment": None,
            "token": None,
            "ice_servers": get_settings().ice_server_list(),
        }

    is_legal, monitoring_allowed = _call_legal_policy(db, chosen)
    if monitoring_allowed:
        _get_or_create_call_session(db, chosen, operator_id=chosen.created_by_id)
    call_token = _create_call_token(chosen.id, clean_role)

    return {
        "active": True,
        "role": clean_role,
        "room": {
            "id": room.id,
            "room_number": room.room_number,
            "location": room.location,
        },
        "is_legal_visit": is_legal,
        "monitoring_allowed": monitoring_allowed,
        "token": call_token,
        "assignment": {
            "id": chosen.id,
            "assignment_code": chosen.assignment_code,
            "room_number": room.room_number,
            "room_location": room.location,
            "prisoner_name": chosen.prisoner.full_name,
            "prisoner_code": chosen.prisoner.prisoner_code,
            "visitor_name": chosen.visitor.full_name,
            "constable_name": chosen.constable.full_name if chosen.constable else None,
            "status": chosen.status,
            "start_time": as_utc(chosen.start_time).isoformat(),
            "end_time": as_utc(chosen.end_time).isoformat(),
            "visitor_checked_in": bool(chosen.visitor_checked_in_at),
            "reassignment_notice": _reassignment_notice_for(db, chosen.id),
        },
        "ice_servers": get_settings().ice_server_list(),
    }


# ==============================================================================
# STATE: LOAD ASSIGNMENT INFO + LIVE TRANSCRIPTS + ALERTS
# ==============================================================================
@call_router.get("/calls/{assignment_id}/state")
def get_call_state(
    assignment_id: str,
    token: Optional[str] = Query(default=None),
    bearer_token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
):
    a = _resolve_assignment(db, assignment_id)
    auth = _authorize_call_access(a.id, db, bearer_token=bearer_token, query_token=token)
    is_legal, monitoring_allowed = _call_legal_policy(db, a)
    session_code = f"CALL-{a.assignment_code}"
    session = db.query(LiveSession).filter(LiveSession.session_code == session_code).first()
    saved_rec = (
        db.query(Recording)
        .filter(Recording.assignment_id == a.id, Recording.storage_key != "")
        .order_by(Recording.created_at.desc())
        .first()
    )
    if not saved_rec and session and session.status in ("STOPPED", "INTERRUPTED") and monitoring_allowed:
        saved_rec = _finalize_call_recording(db, a, session)

    asr_info = get_asr_adapter().status_info()
    engine_label = _asr_engine_label(asr_info)

    items: List[Dict[str, Any]] = []
    if session:
        segs = (
            db.query(TranscriptSegment)
            .filter(TranscriptSegment.live_session_id == session.id)
            .order_by(TranscriptSegment.segment_index.asc())
            .all()
        )
        dets_by_seg = {
            d.segment_id: d
            for d in db.query(Detection).filter(Detection.live_session_id == session.id).all()
            if d.segment_id
        }
        alerts_by_det = {
            al.detection_id: al
            for al in db.query(Alert).filter(Alert.live_session_id == session.id).all()
        }
        for seg in segs:
            det = dets_by_seg.get(seg.id)
            al = alerts_by_det.get(det.id) if det else None
            is_manual = "[Manual]" in (seg.speaker_label or "")
            items.append(
                _serialize_item(
                    seg,
                    det,
                    al,
                    "manual-text-entry" if is_manual else engine_label,
                    session_code=session.session_code,
                )
            )

    is_admin = auth["kind"] == "admin"
    assignment_info: Dict[str, Any] = {
        "id": a.id,
        "assignment_code": a.assignment_code,
        "room_number": a.room.room_number,
        "room_location": a.room.location,
        "start_time": as_utc(a.start_time).isoformat(),
        "end_time": as_utc(a.end_time).isoformat(),
        "status": a.status,
        "prisoner_name": a.prisoner.full_name,
        "prisoner_code": a.prisoner.prisoner_code,
        "visitor_name": a.visitor.full_name,
        "visitor_code": a.visitor.visitor_code,
        "reassignment_notice": _reassignment_notice_for(db, a.id),
    }
    if is_admin:
        assignment_info.update({
            "prisoner_block": a.prisoner.block_ward,
            "prisoner_cell": a.prisoner.cell_number,
            "visitor_relationship": a.visitor.relationship_type,
            "constable_name": a.constable.full_name,
            "constable_badge": a.constable.badge_number,
        })

    presence = call_hub.get_presence(a.id)
    return {
        "assignment": assignment_info,
        "role": auth["role"],
        "is_legal_visit": is_legal,
        "monitoring_allowed": monitoring_allowed,
        "saved_recording_id": saved_rec.id if saved_rec else None,
        "live_session_id": session.id if session else None,
        "session_code": session.session_code if session else f"CALL-{a.assignment_code}",
        "session_status": session.status if session else "WAITING",
        "started_at": as_utc(session.started_at).isoformat() if session and session.started_at else None,
        "ended_at": as_utc(session.ended_at).isoformat() if session and session.ended_at else None,
        "duration_seconds": round(float(session.duration_seconds or 0.0), 1) if session else 0.0,
        "chunks_received": session.chunks_received if session else 0,
        "presence": presence,
        "ice_servers": get_settings().ice_server_list(),
        "asr_engine": get_asr_adapter().status_info(),
        "items": items if is_admin else [],
    }


# ==============================================================================
# AUDIO CHUNK -> EXISTING ASR (SARVAM / WHISPER) -> CONTEXTUAL AI -> WS BROADCAST
# ==============================================================================
@call_router.post("/calls/{assignment_id}/chunk")
async def process_call_audio_chunk(
    assignment_id: str,
    file: UploadFile = File(...),
    speaker_role: str = Form("prisoner"),
    language: str = Form("auto"),
    start_time_sec: float = Form(0.0),
    token: Optional[str] = Query(default=None),
    bearer_token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
):
    a = _resolve_assignment(db, assignment_id)
    auth = _authorize_call_access(
        a.id, db, bearer_token=bearer_token, query_token=token, require_speaker_or_admin=True
    )
    is_legal, monitoring_allowed = _call_legal_policy(db, a)
    if is_legal and not monitoring_allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Legal advocate visits are privileged. Recording and AI screening are disabled by policy.",
        )

    resolved_role = auth["role"] if auth["kind"] == "call" else (speaker_role if speaker_role in ("prisoner", "visitor") else "prisoner")

    data = await file.read()
    if len(data) < 250:
        return {"status": "SKIPPED", "engine": get_asr_adapter().status_info().get("provider", "asr"), "items": []}

    session = _get_or_create_call_session(db, a)
    ext = Path(file.filename or "chunk.webm").suffix.lower() or ".webm"
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
            tmp.write(data)
            tmp_path = Path(tmp.name)

        pcm_bytes = await run_in_threadpool(_decode_audio_to_pcm16, tmp_path)
        if pcm_bytes:
            spool = _call_spool_path(session.id)
            with spool.open("ab") as sp:
                sp.write(pcm_bytes)

        lang_arg = None if language in ("auto", "", "und") else language.split("-")[0]
        asr = get_asr_adapter()
        asr_res = await run_in_threadpool(asr.transcribe_file, tmp_path, lang_arg)
    finally:
        if tmp_path and tmp_path.exists():
            try:
                tmp_path.unlink()
            except Exception:
                pass

    session.chunks_received += 1
    session.bytes_received += len(data)
    session.status = "PROCESSING"

    if asr_res.status != "COMPLETED":
        db.commit()
        payload = {
            "type": "call.status",
            "status": asr_res.status,
            "engine": asr_res.engine,
            "speaker_role": resolved_role,
            "note": asr_res.note,
        }
        await call_hub.broadcast_all(a.id, payload)
        return {"status": asr_res.status, "engine": asr_res.engine, "note": asr_res.note, "items": []}

    idx = (
        db.query(func.count(TranscriptSegment.id))
        .filter(TranscriptSegment.live_session_id == session.id)
        .scalar()
        or 0
    )
    prior_session_ctx = _recent_session_context(db, session.id, limit=2)
    items: List[Dict[str, Any]] = []
    alerts_to_broadcast: List[Dict[str, Any]] = []

    engine_label = (
        _asr_engine_label(fallback=asr_res.engine or "asr")
        if "fallback" not in (asr_res.engine or "")
        else asr_res.engine
    )
    grouped_segs = _merge_short_chunk_segments(list(asr_res.segments))
    n_segs = len(grouped_segs)
    try:
        for local_i, seg_data in enumerate(grouped_segs):
            txt = (seg_data.text or "").strip()
            if not txt:
                continue
            prev_ctx = grouped_segs[local_i - 1].text if local_i > 0 else prior_session_ctx
            next_ctx = grouped_segs[local_i + 1].text if local_i + 1 < n_segs else ""
            neighbor = " | ".join(x for x in (prev_ctx, next_ctx) if x)
            seg, det, alert, _inc = analyze_and_persist_segment(
                db=db,
                text=txt,
                start_time_sec=start_time_sec + seg_data.start_time_sec,
                end_time_sec=start_time_sec + seg_data.end_time_sec,
                speaker_label=_speaker_label_for(resolved_role),
                speaker_uncertainty=False,
                asr_confidence=seg_data.confidence,
                live_session=session,
                segment_index=idx,
                neighbor_context=neighbor,
                source_language_code=seg_data.detected_language or lang_arg,
                text_mode=seg_data.text_mode,
                translated_text=seg_data.translated_text,
                is_demo_data=False,
            )
            idx += 1
            item = _serialize_item(seg, det, alert, engine_label, session_code=session.session_code)
            items.append(item)
            if alert:
                alerts_to_broadcast.append(item["alert"])
    except Exception as exc:
        db.rollback()
        session = db.query(LiveSession).filter(LiveSession.id == session.id).first()
        if session:
            session.status = "INTERRUPTED"
            db.commit()
        err_note = f"AI contextual analysis failed: {exc}"
        await call_hub.broadcast_all(a.id, {"type": "call.status", "status": "FAILED", "note": err_note})
        raise HTTPException(status_code=503, detail=err_note) from exc

    db.commit()
    _attach_late_session_items_to_recording(db, session, a.id)

    for item in items:
        await call_hub.broadcast_all(a.id, {"type": "call.transcript", "item": item})
    for al_dict in alerts_to_broadcast:
        if al_dict:
            await alert_hub.broadcast("alert.created", al_dict)

    return {"status": "COMPLETED", "engine": engine_label, "items": items}


# ==============================================================================
# MANUAL TEXT ANALYSIS (OPTIONAL DEMO / OFFLINE FALLBACK)
# ==============================================================================
@call_router.post("/calls/{assignment_id}/analyze-text")
async def analyze_call_text(
    assignment_id: str,
    payload: CallTextAnalyzeRequest,
    token: Optional[str] = Query(default=None),
    bearer_token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
):
    a = _resolve_assignment(db, assignment_id)
    auth = _authorize_call_access(
        a.id, db, bearer_token=bearer_token, query_token=token, require_speaker_or_admin=True
    )
    is_legal, monitoring_allowed = _call_legal_policy(db, a)
    if is_legal and not monitoring_allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Legal advocate visits are privileged. AI screening is disabled by policy.",
        )
    resolved_role = (
        auth["role"]
        if auth["kind"] == "call"
        else (payload.speaker_role if payload.speaker_role in ("prisoner", "visitor") else "prisoner")
    )
    session = _get_or_create_call_session(db, a)
    idx = (
        db.query(func.count(TranscriptSegment.id))
        .filter(TranscriptSegment.live_session_id == session.id)
        .scalar()
        or 0
    )
    prior_ctx = _recent_session_context(db, session.id, limit=2)
    try:
        seg, det, alert, _inc = analyze_and_persist_segment(
            db=db,
            text=payload.text.strip(),
            start_time_sec=payload.start_time_sec,
            end_time_sec=payload.end_time_sec,
            speaker_label=f"{_speaker_label_for(resolved_role)} [Manual]",
            speaker_uncertainty=False,
            asr_confidence=None,
            live_session=session,
            segment_index=idx,
            neighbor_context=prior_ctx,
            source_language_code=None if payload.language in ("auto", "", "und") else payload.language,
            text_mode="ORIGINAL",
            is_demo_data=False,
        )
    except Exception as exc:
        db.rollback()
        err_note = f"AI contextual analysis failed: {exc}"
        await call_hub.broadcast_all(a.id, {"type": "call.status", "status": "FAILED", "note": err_note})
        raise HTTPException(status_code=503, detail=err_note) from exc
    db.commit()
    _attach_late_session_items_to_recording(db, session, a.id)

    item = _serialize_item(seg, det, alert, "manual-text-entry", session_code=session.session_code)
    await call_hub.broadcast_all(a.id, {"type": "call.transcript", "item": item})
    if alert and item["alert"]:
        await alert_hub.broadcast("alert.created", item["alert"])
    return {"status": "COMPLETED", "item": item}


# ==============================================================================
# STOP CALL
# ==============================================================================
@call_router.post("/calls/{assignment_id}/stop")
async def stop_call_session(
    assignment_id: str,
    token: Optional[str] = Query(default=None),
    bearer_token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
):
    a = _resolve_assignment(db, assignment_id)
    _authorize_call_access(a.id, db, bearer_token=bearer_token, query_token=token)
    session_code = f"CALL-{a.assignment_code}"
    session = db.query(LiveSession).filter(LiveSession.session_code == session_code).first()
    ended_at_iso = datetime.now(timezone.utc).isoformat()
    duration_sec = 0.0
    saved_rec: Optional[Recording] = None
    if session:
        now_utc = datetime.now(timezone.utc)
        session.status = "STOPPED"
        session.ended_at = now_utc
        if session.started_at:
            duration_sec = max(0.0, (now_utc - as_utc(session.started_at)).total_seconds())
            session.duration_seconds = round(duration_sec, 1)
        ended_at_iso = now_utc.isoformat()
        db.commit()
        saved_rec = _finalize_call_recording(db, a, session)
    await call_hub.broadcast_all(
        a.id,
        {
            "type": "call.ended",
            "assignment_id": a.id,
            "ended_at": ended_at_iso,
            "duration_seconds": round(duration_sec, 1),
            "saved_recording_id": saved_rec.id if saved_rec else None,
        },
    )
    if a.room:
        await booth_hub.broadcast_refresh(a.room.room_number, reason="call_ended")
    return {
        "status": "STOPPED",
        "assignment_id": a.id,
        "ended_at": ended_at_iso,
        "duration_seconds": round(duration_sec, 1),
        "saved_recording_id": saved_rec.id if saved_rec else None,
    }


@call_router.post("/calls/{assignment_id}/help")
async def request_booth_help(
    assignment_id: str,
    token: Optional[str] = Query(default=None),
    bearer_token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
):
    """Alert officer monitor and assigned constable when a booth user taps 'Need Help'."""
    a = _resolve_assignment(db, assignment_id)
    auth = _authorize_call_access(a.id, db, bearer_token=bearer_token, query_token=token)
    caller_label = "Prisoner Booth" if auth["role"] == "prisoner" else "Visitor Booth" if auth["role"] == "visitor" else "Monitor"
    title = f"Booth Assistance Requested — {a.assignment_code}"
    message = f"{caller_label} requested assistance in Room {a.room.room_number} ({a.prisoner.full_name} & {a.visitor.full_name})."

    recipient_user_ids = set()
    if a.constable and a.constable.user_id:
        recipient_user_ids.add(a.constable.user_id)
    admin_users = (
        db.query(User)
        .join(Role, User.role_id == Role.id)
        .filter(User.is_active == True, Role.code.in_(ADMIN_ROLES))  # noqa: E712
        .all()
    )
    for adm in admin_users:
        recipient_user_ids.add(adm.id)

    created_notifs: List[Notification] = []
    for uid in recipient_user_ids:
        n = Notification(user_id=uid, assignment_id=a.id, title=title, message=message)
        db.add(n)
        created_notifs.append(n)
    db.commit()
    for n in created_notifs:
        db.refresh(n)
        await visit_notification_hub.send_to_user(
            n.user_id,
            {
                "type": "notification",
                "notification": {
                    "id": n.id,
                    "user_id": n.user_id,
                    "assignment_id": n.assignment_id,
                    "title": n.title,
                    "message": n.message,
                    "is_read": n.is_read,
                    "created_at": as_utc(n.created_at).isoformat(),
                },
            },
        )
    await call_hub.broadcast_all(
        a.id,
        {
            "type": "call.help",
            "role": auth["role"],
            "assignment_code": a.assignment_code,
            "room_number": a.room.room_number,
            "message": message,
        },
    )
    return {"status": "HELP_REQUESTED", "message": message}


# ==============================================================================
# WEBSOCKET: WEBRTC SIGNALING + LIVE TRANSCRIPT STREAM
# ==============================================================================
@call_ws_router.websocket("/ws/call/{assignment_id}")
async def websocket_call_signaling(
    websocket: WebSocket,
    assignment_id: str,
    role: str = Query(default="monitor"),
    token: Optional[str] = Query(default=None),
):
    if not token or role not in VALID_CALL_ROLES:
        await websocket.close(code=4401)
        return

    db = SessionLocal()
    try:
        a = _resolve_assignment(db, assignment_id)
        try:
            decoded = _decode_call_token(token, a.id)
        except HTTPException:
            await websocket.close(code=4401)
            return

        if decoded["kind"] == "call":
            resolved_role = decoded["role"]
        else:
            user = db.query(User).filter(User.id == decoded.get("sub")).first()
            if not user or not user.is_active or not user.role or user.role.code.upper() not in ADMIN_ROLES:
                await websocket.close(code=4403)
                return
            resolved_role = "monitor"
        resolved_aid = a.id
    finally:
        db.close()

    await call_hub.join(resolved_aid, resolved_role, websocket)
    try:
        while True:
            raw_text = await websocket.receive_text()
            try:
                data = json.loads(raw_text)
            except (ValueError, TypeError):
                continue
            if not isinstance(data, dict):
                continue
            msg_type = data.get("type")
            if msg_type in ("webrtc.offer", "webrtc.answer", "webrtc.ice") and resolved_role in ("prisoner", "visitor"):
                await call_hub.relay_to_peer(
                    resolved_aid,
                    sender_role=resolved_role,
                    payload={**data, "from": resolved_role},
                )
            elif msg_type == "ping":
                await websocket.send_json({"type": "pong"})
    except (WebSocketDisconnect, Exception):
        was_removed = await call_hub.leave(resolved_aid, resolved_role, websocket)
        still_present = (
            resolved_role in ("prisoner", "visitor")
            and bool(call_hub.get_presence(resolved_aid).get(f"{resolved_role}_connected"))
        )
        if was_removed and not still_present and resolved_role in ("prisoner", "visitor"):
            db2 = SessionLocal()
            try:
                a2 = _resolve_assignment(db2, resolved_aid)
                s2 = db2.query(LiveSession).filter(LiveSession.session_code == f"CALL-{a2.assignment_code}").first()
                if s2 and s2.status not in ("STOPPED",):
                    now_utc = datetime.now(timezone.utc)
                    s2.status = "INTERRUPTED"
                    s2.ended_at = s2.ended_at or now_utc
                    if s2.started_at and not s2.duration_seconds:
                        s2.duration_seconds = round(max(0.0, (now_utc - as_utc(s2.started_at)).total_seconds()), 1)
                    db2.commit()
                    _finalize_call_recording(db2, a2, s2)
            except Exception:
                pass
            finally:
                db2.close()


@call_ws_router.websocket("/ws/booth/{room_code}")
async def websocket_booth_kiosk(websocket: WebSocket, room_code: str):
    """Push channel for fixed room booth terminals (triggers instant refresh when visits change)."""
    await booth_hub.connect(room_code, websocket)
    try:
        while True:
            raw_text = await websocket.receive_text()
            try:
                data = json.loads(raw_text)
            except (ValueError, TypeError):
                continue
            if isinstance(data, dict) and data.get("type") == "ping":
                await websocket.send_json({"type": "pong"})
    except (WebSocketDisconnect, Exception):
        await booth_hub.disconnect(room_code, websocket)
