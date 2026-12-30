"""PRISON360 unified REST and WebSocket API routers."""

from __future__ import annotations

import csv
import io
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response, StreamingResponse
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import SessionLocal, engine, get_db
from app.core.security import (
    create_access_token,
    decode_access_token,
    get_current_user,
    get_user_permissions,
    hash_password,
    require_permissions,
    verify_password,
)
from app.core.storage import ALLOWED_AUDIO_EXTENSIONS, get_storage_backend
from app.models.entities import (
    Alert,
    ApprovedContact,
    Assignment,
    AudioSource,
    AuditLog,
    CellMovement,
    Constable,
    Detection,
    DetectionCategory,
    DetectionConfigVersion,
    DetectionRule,
    EvidenceNote,
    Incident,
    LiveSession,
    Prison,
    PrisonCell,
    Prisoner,
    Recording,
    Role,
    Room,
    SystemSetting,
    TranscriptSegment,
    User,
    Visitor,
)
from app.schemas.api import (
    AlertOut,
    AlertUpdateRequest,
    AnalyzeTextRequest,
    AudioSourceCreate,
    AudioSourceOut,
    AuditLogOut,
    DetectionCategoryOut,
    DetectionCategoryUpdate,
    DetectionOut,
    DetectionRuleCreate,
    DetectionRuleOut,
    DetectionRulePropose,
    DetectionRuleReview,
    DetectionRuleUpdate,
    EvidenceNoteCreate,
    EvidenceNoteOut,
    IncidentOut,
    IncidentUpdateRequest,
    LiveSessionCreate,
    LiveSessionOut,
    LoginRequest,
    RecordingDetailOut,
    RecordingOut,
    RecordingStatusOut,
    RoleSummary,
    SystemSettingOut,
    SystemSettingUpdate,
    TokenResponse,
    TranscriptSegmentOut,
    UserCreateRequest,
    UserSummary,
    UserUpdateRequest,
)
from app.services.asr_adapter import get_asr_adapter
from app.services.audio_utils import inspect_audio_metadata, validate_audio_bytes
from app.services.search_utils import expand_search_terms
from app.services.audit import record_audit_event
from app.services.contextual_classifier import get_contextual_classifier
from app.services.language_id import identify_segment_language
from app.services.live_hub import alert_hub
from app.services.pipeline import analyze_and_persist_segment

api_router = APIRouter()
ws_router = APIRouter()
_setup_lock = threading.Lock()


def _compute_review_status(recording_id: str, db: Session) -> str:
    """Compute honest review status from real alerts linked to this recording."""
    statuses = [
        row[0]
        for row in db.query(Alert.status).filter(Alert.recording_id == recording_id).all()
    ]
    if not statuses:
        return "NONE"
    if any(s in ("ACKNOWLEDGED", "UNDER_REVIEW", "ESCALATED") for s in statuses):
        return "IN_REVIEW"
    if any(s == "NEW" for s in statuses):
        return "PENDING_REVIEW"
    return "REVIEWED"


def _set_recording_progress(
    db: Session,
    rec: Recording,
    *,
    status_val: Optional[str] = None,
    stage: Optional[str] = None,
    progress: Optional[int] = None,
    note: Optional[str] = None,
) -> None:
    if status_val is not None:
        rec.processing_status = status_val
    if stage is not None:
        rec.processing_stage = stage
    if progress is not None:
        rec.processing_progress = max(0, min(100, int(progress)))
    if note is not None:
        rec.processing_note = note
    db.commit()


def _replace_unreviewed_recording_outputs(db: Session, rec_id: str) -> None:
    db.query(Incident).filter(
        Incident.recording_id == rec_id,
        Incident.is_auto_generated == True,  # noqa: E712
        Incident.status == "PENDING_REVIEW",
    ).delete(synchronize_session=False)
    db.query(Alert).filter(
        Alert.recording_id == rec_id,
        Alert.status == "NEW",
    ).delete(synchronize_session=False)
    remaining_det_ids = {
        a.detection_id for a in db.query(Alert).filter(Alert.recording_id == rec_id).all() if a.detection_id
    }
    del_det_q = db.query(Detection).filter(Detection.recording_id == rec_id)
    if remaining_det_ids:
        del_det_q = del_det_q.filter(~Detection.id.in_(remaining_det_ids))
    del_det_q.delete(synchronize_session=False)
    if remaining_det_ids:
        db.query(Detection).filter(Detection.id.in_(remaining_det_ids)).update(
            {Detection.segment_id: None}, synchronize_session=False
        )
    db.query(TranscriptSegment).filter(TranscriptSegment.recording_id == rec_id).delete(synchronize_session=False)


def _neighbor_window(texts: List[str], idx: int, prev_k: int = 2, next_k: int = 1) -> str:
    """Build multi-turn surrounding dialogue from up to prev_k preceding and next_k following segments."""
    parts: List[str] = []
    start = max(0, idx - prev_k)
    for j in range(start, idx):
        t = (texts[j] or "").strip()
        if t:
            parts.append(t)
    end = min(len(texts), idx + 1 + next_k)
    for j in range(idx + 1, end):
        t = (texts[j] or "").strip()
        if t:
            parts.append(t)
    return " | ".join(parts)


def _process_recording_background(recording_id: str, language: Optional[str], is_reprocess: bool = False) -> None:
    """Background worker that transcribes & analyses a recording while persisting real progress."""
    import asyncio

    db = SessionLocal()
    created_alert_payloads: List[dict] = []
    try:
        rec = db.query(Recording).filter(Recording.id == recording_id).first()
        if not rec or not rec.storage_key:
            return
        storage = get_storage_backend()
        if not storage.exists(rec.storage_key):
            _set_recording_progress(
                db, rec, status_val="FAILED", stage="FAILED", progress=100, note="Audio file missing in storage vault."
            )
            return

        _set_recording_progress(
            db, rec, status_val="PROCESSING", stage="VALIDATING", progress=15, note="Validating stored audio stream…"
        )
        saved_path = storage.get_path(rec.storage_key)
        lang_arg = None if (not language or language in ("auto", "und")) else language.split("-")[0]

        _set_recording_progress(
            db, rec, status_val="PROCESSING", stage="TRANSCRIBING", progress=30, note="Running speech-to-text transcription…"
        )
        asr_result = get_asr_adapter().transcribe_file(saved_path, language=lang_arg)
        rec.asr_engine_used = asr_result.engine
        rec.processing_note = asr_result.note

        if asr_result.status == "COMPLETED" and asr_result.segments:
            if is_reprocess:
                _replace_unreviewed_recording_outputs(db, rec.id)
                rec.detected_languages = []
                db.flush()

            n_segs = len(asr_result.segments)
            _set_recording_progress(
                db,
                rec,
                status_val="PROCESSING",
                stage="ANALYSING",
                progress=70,
                note=f"Analysing {n_segs} timestamped transcript segment(s) with contextual AI…",
            )
            created_alerts: List[Alert] = []
            seg_texts_bg = [s.text for s in asr_result.segments]
            for idx, seg in enumerate(asr_result.segments):
                neighbor = _neighbor_window(seg_texts_bg, idx)
                _, _, alert, _ = analyze_and_persist_segment(
                    db=db,
                    text=seg.text,
                    start_time_sec=seg.start_time_sec,
                    end_time_sec=seg.end_time_sec,
                    speaker_label=seg.speaker_label,
                    speaker_uncertainty=seg.speaker_uncertainty,
                    asr_confidence=seg.confidence,
                    recording=rec,
                    segment_index=idx,
                    neighbor_context=neighbor,
                    source_language_code=seg.detected_language or lang_arg,
                    text_mode=seg.text_mode,
                    translated_text=seg.translated_text,
                    is_demo_data=rec.is_demo_data,
                )
                if alert:
                    created_alerts.append(alert)
                pct = 70 + int(((idx + 1) / max(1, n_segs)) * 28)
                rec.processing_progress = min(98, pct)

            rec.processing_status = "COMPLETED"
            rec.processing_stage = "COMPLETED"
            rec.processing_progress = 100
            rec.analyzed_at = datetime.now(timezone.utc)
            db.commit()

            # Full-context Sarvam 105B investigation (catches cross-turn conspiracy & novel disguised speech)
            try:
                from app.services.sarvam_investigator import investigate_and_apply_recording

                inv_report = investigate_and_apply_recording(db, rec, actor_user=None)
                if inv_report.new_alerts_created > 0:
                    extra_alerts = (
                        db.query(Alert)
                        .filter(Alert.recording_id == rec.id)
                        .order_by(Alert.created_at.desc())
                        .limit(inv_report.new_alerts_created)
                        .all()
                    )
                    created_alerts.extend(extra_alerts)
            except Exception:
                pass

            names = _user_name_map(db)
            created_alert_payloads = [_serialize_alert(a, names).model_dump(mode="json") for a in created_alerts]
        else:
            existing_seg_cnt = (
                db.query(func.count(TranscriptSegment.id)).filter(TranscriptSegment.recording_id == rec.id).scalar() or 0
            )
            if is_reprocess and existing_seg_cnt > 0:
                _set_recording_progress(
                    db,
                    rec,
                    stage="COMPLETED",
                    progress=100,
                    note=f"{asr_result.note} (Preserved {existing_seg_cnt} existing transcript segment(s).)",
                )
            else:
                _set_recording_progress(
                    db,
                    rec,
                    status_val=asr_result.status,
                    stage=asr_result.status,
                    progress=100,
                    note=asr_result.note,
                )
    except Exception as exc:
        db.rollback()
        rec = db.query(Recording).filter(Recording.id == recording_id).first()
        if rec:
            _set_recording_progress(
                db,
                rec,
                status_val="FAILED",
                stage="FAILED",
                progress=100,
                note=f"Background processing failed: {exc}",
            )
    finally:
        db.close()

    if created_alert_payloads:
        try:
            loop = asyncio.get_event_loop()
            if loop.is_running():
                for pl in created_alert_payloads:
                    loop.create_task(alert_hub.broadcast("alert.created", pl))
            else:
                for pl in created_alert_payloads:
                    loop.run_until_complete(alert_hub.broadcast("alert.created", pl))
        except Exception:
            pass


def _serialize_recording(rec: Recording, db: Session) -> RecordingOut:
    seg_count = db.query(func.count(TranscriptSegment.id)).filter(TranscriptSegment.recording_id == rec.id).scalar() or 0
    det_count = (
        db.query(func.count(Detection.id))
        .filter(Detection.recording_id == rec.id, Detection.category_code != "ROUTINE")
        .scalar()
        or 0
    )
    prisoner_id = rec.prisoner_id
    visitor_id = rec.visitor_id
    if rec.assignment_id and (not prisoner_id or not visitor_id):
        asn = db.query(Assignment).filter(Assignment.id == rec.assignment_id).first()
        if asn:
            prisoner_id = prisoner_id or asn.prisoner_id
            visitor_id = visitor_id or asn.visitor_id

    prisoner = db.query(Prisoner).filter(Prisoner.id == prisoner_id).first() if prisoner_id else None
    visitor = db.query(Visitor).filter(Visitor.id == visitor_id).first() if visitor_id else None

    return RecordingOut(
        id=rec.id,
        reference_code=rec.reference_code,
        title=rec.title,
        original_filename=rec.original_filename,
        content_type=rec.content_type,
        file_size_bytes=rec.file_size_bytes,
        duration_seconds=rec.duration_seconds,
        sample_rate=rec.sample_rate,
        channels=rec.channels,
        integrity_hash_sha256=rec.integrity_hash_sha256,
        facility_zone=rec.facility_zone,
        source_id=rec.source_id,
        prisoner_id=prisoner.id if prisoner else prisoner_id,
        prisoner_code=prisoner.prisoner_code if prisoner else None,
        prisoner_name=prisoner.full_name if prisoner else None,
        visitor_id=visitor.id if visitor else visitor_id,
        visitor_code=visitor.visitor_code if visitor else None,
        visitor_name=visitor.full_name if visitor else None,
        assignment_id=rec.assignment_id,
        participant_label=rec.participant_label,
        consent_status=rec.consent_status,
        processing_status=rec.processing_status,
        processing_progress=int(rec.processing_progress or 0),
        processing_stage=rec.processing_stage or rec.processing_status,
        processing_note=rec.processing_note,
        review_status=_compute_review_status(rec.id, db),
        asr_engine_used=rec.asr_engine_used,
        detected_languages=list(rec.detected_languages or []),
        waveform_peaks=list(rec.waveform_peaks or []),
        is_demo_data=rec.is_demo_data,
        retention_days=rec.retention_days,
        recorded_at=rec.recorded_at,
        created_at=rec.created_at,
        analyzed_at=rec.analyzed_at,
        has_audio_file=bool(rec.storage_key and get_storage_backend().exists(rec.storage_key)),
        detection_count=det_count,
        segment_count=seg_count,
    )


def _user_name_map(db: Session) -> dict[str, str]:
    return {u.id: u.full_name for u in db.query(User).all()}


def _serialize_alert(alert: Alert, names: dict[str, str], db: Optional[Session] = None) -> AlertOut:
    ai_explanation = ""
    surrounding_context = ""
    surrounding_segments: List[dict] = []
    call_id: Optional[str] = None
    audio_recording_id: Optional[str] = alert.recording_id

    if db is not None:
        det = db.query(Detection).filter(Detection.id == alert.detection_id).first() if alert.detection_id else None
        if det:
            ai_explanation = det.explanation or ""
            surrounding_context = det.surrounding_context or ""

        if alert.live_session_id:
            sess = db.query(LiveSession).filter(LiveSession.id == alert.live_session_id).first()
            if sess:
                call_id = sess.session_code
                if not audio_recording_id and sess.assignment_id:
                    linked_rec = (
                        db.query(Recording.id)
                        .filter(Recording.assignment_id == sess.assignment_id)
                        .order_by(Recording.created_at.desc())
                        .first()
                    )
                    if linked_rec:
                        audio_recording_id = linked_rec[0]
        elif alert.recording_id:
            rec_row = db.query(Recording.reference_code).filter(Recording.id == alert.recording_id).first()
            if rec_row:
                call_id = rec_row[0]

        seg_q = None
        if alert.recording_id:
            seg_q = db.query(TranscriptSegment).filter(TranscriptSegment.recording_id == alert.recording_id)
        elif alert.live_session_id:
            seg_q = db.query(TranscriptSegment).filter(TranscriptSegment.live_session_id == alert.live_session_id)

        if seg_q is not None:
            all_segs = seg_q.order_by(TranscriptSegment.segment_index.asc()).all()
            target_seg_id = det.segment_id if det else None
            target_idx = next((i for i, s in enumerate(all_segs) if s.id == target_seg_id), None)
            if target_idx is None:
                target_idx = next((i for i, s in enumerate(all_segs) if s.start_time_sec == alert.timestamp_sec), 0)
            lo = max(0, target_idx - 2)
            hi = min(len(all_segs), target_idx + 3)
            for i in range(lo, hi):
                s = all_segs[i]
                surrounding_segments.append({
                    "id": s.id,
                    "speaker_label": s.speaker_label,
                    "start_time_sec": s.start_time_sec,
                    "end_time_sec": s.end_time_sec,
                    "text": s.text,
                    "is_target": (i == target_idx),
                })

    return AlertOut(
        id=alert.id,
        alert_code=alert.alert_code,
        detection_id=alert.detection_id,
        recording_id=alert.recording_id,
        live_session_id=alert.live_session_id,
        conversation_id=alert.recording_id or alert.live_session_id,
        call_id=call_id,
        audio_recording_id=audio_recording_id,
        category_code=alert.category_code,
        category_name=alert.category_name,
        priority=alert.priority,
        status=alert.status,
        summary=alert.summary,
        excerpt=alert.excerpt,
        ai_explanation=ai_explanation,
        surrounding_context=surrounding_context,
        surrounding_segments=surrounding_segments,
        timestamp_sec=alert.timestamp_sec,
        assigned_to_id=alert.assigned_to_id,
        assigned_to_name=names.get(alert.assigned_to_id) if alert.assigned_to_id else None,
        officer_remarks=alert.officer_remarks,
        history=list(alert.history or []),
        acknowledged_at=alert.acknowledged_at,
        resolved_at=alert.resolved_at,
        is_demo_data=alert.is_demo_data,
        created_at=alert.created_at,
    )


def _serialize_incident(inc: Incident, names: dict[str, str]) -> IncidentOut:
    return IncidentOut(
        id=inc.id,
        reference_code=inc.reference_code,
        alert_id=inc.alert_id,
        detection_id=inc.detection_id,
        recording_id=inc.recording_id,
        live_session_id=inc.live_session_id,
        category_code=inc.category_code,
        category_name=inc.category_name,
        priority=inc.priority,
        status=inc.status,
        title=inc.title,
        transcript_excerpt=inc.transcript_excerpt,
        start_time_sec=inc.start_time_sec,
        end_time_sec=inc.end_time_sec,
        detection_metadata=dict(inc.detection_metadata or {}),
        assigned_to_id=inc.assigned_to_id,
        assigned_to_name=names.get(inc.assigned_to_id) if inc.assigned_to_id else None,
        officer_remarks=inc.officer_remarks,
        escalated_by_id=inc.escalated_by_id,
        escalated_by_name=names.get(inc.escalated_by_id) if inc.escalated_by_id else None,
        escalated_at=inc.escalated_at,
        escalation_note=inc.escalation_note or "",
        closure_approved_by_id=inc.closure_approved_by_id,
        closure_approved_by_name=names.get(inc.closure_approved_by_id) if inc.closure_approved_by_id else None,
        closure_approved_at=inc.closure_approved_at,
        closure_note=inc.closure_note or "",
        review_history=list(inc.review_history or []),
        is_auto_generated=inc.is_auto_generated,
        is_demo_data=inc.is_demo_data,
        created_at=inc.created_at,
        updated_at=inc.updated_at,
    )


def _bump_config_version(db: Session, summary: str, actor: User) -> int:
    latest = db.query(DetectionConfigVersion).order_by(DetectionConfigVersion.version_number.desc()).first()
    next_ver = (latest.version_number + 1) if latest else 1
    db.add(DetectionConfigVersion(version_number=next_ver, summary=summary, created_by_id=actor.id))
    db.flush()
    return next_ver


# ==============================================================================
# HEALTH & AI ENGINE STATUS
# ==============================================================================
@api_router.get("/health", tags=["Health"])
def health_check(db: Session = Depends(get_db)):
    settings = get_settings()
    asr = get_asr_adapter().status_info()
    db_ok = True
    try:
        db.execute(func.now())
    except Exception:
        db_ok = False

    return {
        "status": "ok" if db_ok else "degraded",
        "database_backend": "sqlite" if settings.is_sqlite else "postgresql",
        "asr_engine": asr,
        "classifier": {"provider": settings.classifier_provider, "model_name": "contextual-rules-v1"},
        "turn_configured": bool(settings.turn_urls.strip()),
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@api_router.get("/intelligence/status", tags=["AI Intelligence"])
def intelligence_status(
    current_user: User = Depends(require_permissions("dashboard:view")),
    db: Session = Depends(get_db),
):
    from app.services.diarization_adapter import get_diarization_adapter
    from app.services.ml_offensive_adapter import get_offensive_ml_classifier

    reviewed_detections_count = (
        db.query(func.count(Detection.id))
        .filter(Detection.review_status.in_(["CONFIRMED", "DISMISSED", "CORRECTED"]))
        .scalar()
        or 0
    )
    annotation_count = 0
    try:
        from app.models.annotations import AnnotationItem

        annotation_count = db.query(func.count(AnnotationItem.id)).scalar() or 0
    except Exception:
        annotation_count = 0

    settings = get_settings()
    off_ml = get_offensive_ml_classifier()
    off_ready = off_ml.is_available()
    asr_info = get_asr_adapter().status_info()
    if asr_info.get("provider") == "sarvam":
        asr_info["multilingual_strategy"] = (
            f"Native-language transcription ONLY via Sarvam AI ({asr_info.get('model_size')}, "
            f"mode={asr_info.get('mode')}, zero English translation). "
            "Supports Kannada, Hindi, English, Tamil, Telugu, and code-mixed speech. "
            "Consented demo / approved deployment only — audio is sent to Sarvam AI cloud API."
        )
    else:
        asr_info["multilingual_strategy"] = (
            "Native-language transcription ONLY (task='transcribe', translation disabled). "
            "Note: faster-whisper (small) has weak native Kannada script accuracy; "
            "set SARVAM_API_KEY in .env to enable Sarvam AI or use a Kannada-specialized local model."
        )
    return {
        "asr": asr_info,
        "diarization": get_diarization_adapter().status_info(),
        "training_readiness": {
            "human_reviewed_detections": reviewed_detections_count,
            "annotation_studio_items": annotation_count,
            "annotation_workspace_url": "/annotations",
            "honest_disclosure": (
                "The auxiliary ML model (dcm-kn-en-charword-v2) was trained on public YouTube comments "
                "(offensive-language proxy only), NOT real prison threats. Collect approved human-reviewed "
                "labels in Annotation Studio (/annotations) before training a dedicated prison-threat classifier."
            ),
        },
        "classifier": {
            "provider": settings.classifier_provider,
            "model_name": "contextual-rules-v1 + dcm-kn-en-charword-v2" if off_ready else "contextual-rules-v1",
            "auxiliary_ml_model": {
                "model_id": off_ml.model_id,
                "available": off_ready,
                "scope": "Kannada / Kannada-English abusive language fallback ONLY (trained on YouTube comments, NOT prison threats).",
                "format": "Pure NumPy/JSON portable weights (zero pickle skew)",
            },
            "capabilities": [
                "Contextual negation, news-report & hypothetical suppression",
                "Reported-speech de-escalation across surrounding segments",
                "Source-language preservation separate from English translation",
                "Versioned administrator-managed indicator rules (11 categories incl. Extortion & Bribery)",
            ],
            "note": (
                "Local-first deterministic contextual engine with rule-based indicator scores "
                "(NOT calibrated probabilities). No external LLM API required. All outputs are "
                "preliminary indicators requiring human verification."
            ),
        },
        "ethics_guardrails": {
            "voice_id_as_proof_of_identity": False,
            "emotion_or_guilt_inference": False,
            "mandatory_human_verification": True,
        },
    }


# ==============================================================================
# AUTHENTICATION & ONE-TIME INITIAL SETUP
# ==============================================================================
@api_router.get("/auth/setup-status", tags=["Auth"])
def setup_status(db: Session = Depends(get_db)):
    """Check whether initial administrator setup is required (zero users exist)."""
    return {"setup_required": (db.query(func.count(User.id)).scalar() or 0) == 0}


@api_router.post("/auth/setup", response_model=TokenResponse, status_code=201, tags=["Auth"])
def initial_admin_setup(payload: UserCreateRequest, request: Request, db: Session = Depends(get_db)):
    """One-time creation of the initial system administrator account.

    Guarded by a process lock and database transaction; disabled permanently once any user exists.
    """
    with _setup_lock:
        if (db.query(func.count(User.id)).scalar() or 0) > 0:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Initial setup is already complete. Please sign in.",
            )
        admin_role = db.query(Role).filter(Role.code == "ADMIN").first()
        if not admin_role:
            raise HTTPException(status_code=500, detail="System roles are not initialized.")

        user = User(
            email=payload.email.lower().strip(),
            full_name=payload.full_name.strip(),
            badge_number=payload.badge_number,
            facility=payload.facility.strip() or "Unassigned",
            password_hash=hash_password(payload.password),
            role_id=admin_role.id,
            is_active=True,
            last_login_at=datetime.now(timezone.utc),
        )
        db.add(user)
        db.flush()
        record_audit_event(
            db,
            action="INITIAL_ADMIN_CREATED",
            resource_type="USER",
            resource_id=user.id,
            actor=user,
            details={"email": user.email},
            ip_address=request.client.host if request.client else None,
        )
        db.commit()
        db.refresh(user)

    settings = get_settings()
    token = create_access_token(subject=user.id, role=user.role.code)
    return TokenResponse(
        access_token=token,
        expires_in_minutes=settings.access_token_expire_minutes,
        user=UserSummary.model_validate(user),
    )


_login_failures: dict[str, list[float]] = {}
_login_lock = threading.Lock()


def _reset_login_rate_limits() -> None:
    """Test helper to reset in-memory login throttle state."""
    with _login_lock:
        _login_failures.clear()


def _check_login_rate_limit(client_ip: str, email: str, max_attempts: int, window_sec: int) -> int:
    """Return Retry-After seconds if rate-limited, else 0."""
    import time

    now = time.time()
    cutoff = now - window_sec
    keys = (f"pair:{client_ip}:{email}", f"ip:{client_ip}")
    with _login_lock:
        retry_after = 0
        for k in keys:
            hits = [ts for ts in _login_failures.get(k, []) if ts >= cutoff]
            _login_failures[k] = hits
            limit = max_attempts if k.startswith("pair:") else max_attempts * 3
            if len(hits) >= limit:
                oldest = min(hits)
                retry_after = max(retry_after, int(max(1, (oldest + window_sec) - now)))
        return retry_after


def _record_login_failure(client_ip: str, email: str) -> None:
    import time

    now = time.time()
    with _login_lock:
        for k in (f"pair:{client_ip}:{email}", f"ip:{client_ip}"):
            _login_failures.setdefault(k, []).append(now)


def _clear_login_failures(client_ip: str, email: str) -> None:
    with _login_lock:
        _login_failures.pop(f"pair:{client_ip}:{email}", None)


@api_router.post("/auth/login", response_model=TokenResponse, tags=["Auth"])
def login(payload: LoginRequest, request: Request, db: Session = Depends(get_db)):
    settings = get_settings()
    client_ip = request.client.host if request.client else "unknown"
    norm_email = payload.email.lower().strip()
    retry_after = _check_login_rate_limit(
        client_ip, norm_email, settings.login_rate_limit_max_attempts, settings.login_rate_limit_window_seconds
    )
    if retry_after > 0:
        record_audit_event(
            db,
            action="LOGIN_RATE_LIMITED",
            resource_type="AUTH",
            details={"email": norm_email, "retry_after_sec": retry_after},
            ip_address=client_ip,
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many failed login attempts. Try again in {retry_after} seconds.",
            headers={"Retry-After": str(retry_after)},
        )

    user = db.query(User).filter(User.email == norm_email).first()
    if not user or not verify_password(payload.password, user.password_hash):
        _record_login_failure(client_ip, norm_email)
        record_audit_event(
            db,
            action="LOGIN_FAILED",
            resource_type="AUTH",
            details={"email": norm_email},
            ip_address=client_ip,
        )
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is deactivated.")

    _clear_login_failures(client_ip, norm_email)
    user.last_login_at = datetime.now(timezone.utc)
    record_audit_event(
        db,
        action="LOGIN_SUCCESS",
        resource_type="AUTH",
        resource_id=user.id,
        actor=user,
        ip_address=client_ip,
    )
    db.commit()
    db.refresh(user)

    token = create_access_token(subject=user.id, role=user.role.code)
    return TokenResponse(
        access_token=token,
        expires_in_minutes=settings.access_token_expire_minutes,
        user=UserSummary.model_validate(user),
    )


@api_router.get("/auth/me", response_model=UserSummary, tags=["Auth"])
def get_me(current_user: User = Depends(get_current_user)):
    return UserSummary.model_validate(current_user)


# ==============================================================================
# DASHBOARD OVERVIEW
# ==============================================================================
@api_router.get("/dashboard/overview", tags=["Dashboard"])
def dashboard_overview(
    days: Optional[int] = Query(default=None, ge=1, le=365),
    category: Optional[str] = Query(default=None),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    current_user: User = Depends(require_permissions("dashboard:view")),
    db: Session = Depends(get_db),
):
    from collections import Counter, defaultdict
    from datetime import timedelta

    now_utc = datetime.now(timezone.utc)
    cutoff_start: Optional[datetime] = None
    cutoff_end: Optional[datetime] = None
    if start_date:
        try:
            cutoff_start = datetime.fromisoformat(start_date).replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    elif days:
        cutoff_start = now_utc - timedelta(days=days)
    if end_date:
        try:
            cutoff_end = datetime.fromisoformat(end_date).replace(tzinfo=timezone.utc) + timedelta(days=1)
        except ValueError:
            pass

    rec_q = db.query(Recording)
    alert_q = db.query(Alert)
    det_q = db.query(Detection).filter(Detection.category_code != "ROUTINE")
    inc_q = db.query(Incident)
    if cutoff_start:
        rec_q = rec_q.filter(Recording.created_at >= cutoff_start)
        alert_q = alert_q.filter(Alert.created_at >= cutoff_start)
        det_q = det_q.filter(Detection.created_at >= cutoff_start)
        inc_q = inc_q.filter(Incident.created_at >= cutoff_start)
    if cutoff_end:
        rec_q = rec_q.filter(Recording.created_at < cutoff_end)
        alert_q = alert_q.filter(Alert.created_at < cutoff_end)
        det_q = det_q.filter(Detection.created_at < cutoff_end)
        inc_q = inc_q.filter(Incident.created_at < cutoff_end)
    if category and category.strip() and category.upper() != "ALL":
        cat_code = category.strip().upper()
        alert_q = alert_q.filter(Alert.category_code == cat_code)
        det_q = det_q.filter(Detection.category_code == cat_code)
        inc_q = inc_q.filter(Incident.category_code == cat_code)

    from app.services.call_hub import call_hub

    total_recordings = rec_q.count()
    analysed_recordings = rec_q.filter(Recording.processing_status == "COMPLETED").count()
    candidate_live_rows = (
        db.query(LiveSession)
        .filter(LiveSession.status.in_(["WAITING", "CONNECTING", "RECEIVING", "PROCESSING"]))
        .order_by(LiveSession.started_at.desc())
        .all()
    )
    active_live_rows: List[LiveSession] = []
    for s in candidate_live_rows:
        if s.status in ("CONNECTING", "RECEIVING", "PROCESSING"):
            active_live_rows.append(s)
        elif s.assignment_id:
            pres = call_hub.get_presence(s.assignment_id)
            if pres.get("prisoner_connected") or pres.get("visitor_connected"):
                active_live_rows.append(s)
    active_live = len(active_live_rows)

    all_alerts = alert_q.order_by(Alert.created_at.desc()).all()
    pending_alerts_rows = [a for a in all_alerts if a.status == "NEW"]
    pending_reviews = len(pending_alerts_rows)
    high_priority_alerts = sum(
        1 for a in pending_alerts_rows if a.priority in ("HIGH", "CRITICAL")
    )
    resolved_alerts = sum(
        1 for a in all_alerts if a.status in ("CONFIRMED", "RESOLVED", "DISMISSED", "FALSE_POSITIVE")
    )

    flagged_segments = (
        db.query(func.count(TranscriptSegment.id))
        .filter(TranscriptSegment.is_flagged == True)  # noqa: E712
        .scalar()
        or 0
    )
    open_incidents = (
        db.query(func.count(Incident.id))
        .filter(Incident.status.in_(["PENDING_REVIEW", "UNDER_INVESTIGATION", "ESCALATED"]))
        .scalar()
        or 0
    )

    # Category-wise distribution from filtered Detection rows
    all_dets = det_q.all()
    cat_counts: Counter = Counter()
    flagged_conv_ids: set[str] = set()
    for d in all_dets:
        cat_counts[(d.category_code, d.category_name)] += 1
        cid = d.recording_id or d.live_session_id
        if cid:
            flagged_conv_ids.add(cid)
    category_distribution = [
        {"category_code": code, "category": name, "count": cnt}
        for (code, name), cnt in cat_counts.most_common()
    ]

    all_incidents = inc_q.order_by(Incident.created_at.desc()).all()
    inc_cat_counts: Counter = Counter((i.category_code, i.category_name) for i in all_incidents)
    incident_category_distribution = [
        {"category_code": code, "category": name, "count": cnt}
        for (code, name), cnt in inc_cat_counts.most_common()
    ]

    # Priority distribution from filtered Alert rows
    prio_counts: Counter = Counter(a.priority for a in all_alerts)
    priority_distribution = [
        {"priority": p, "count": prio_counts.get(p, 0)}
        for p in ("CRITICAL", "HIGH", "MEDIUM", "LOW")
    ]

    # Daily & Weekly alert trends (derived purely from real DB Alert timestamps)
    daily_map: dict[str, dict[str, int]] = defaultdict(lambda: {"total": 0, "high_critical": 0})
    weekly_map: dict[str, int] = defaultdict(int)
    for a in all_alerts:
        dt = a.created_at
        if dt is None:
            continue
        day_key = dt.strftime("%Y-%m-%d")
        daily_map[day_key]["total"] += 1
        if a.priority in ("HIGH", "CRITICAL"):
            daily_map[day_key]["high_critical"] += 1
        iso_year, iso_week, _ = dt.isocalendar()
        weekly_map[f"{iso_year}-W{iso_week:02d}"] += 1

    daily_trends = [
        {"date": k, "total": v["total"], "high_critical": v["high_critical"]}
        for k, v in sorted(daily_map.items())
    ]
    weekly_trends = [
        {"week": k, "count": v}
        for k, v in sorted(weekly_map.items())
    ]

    names = _user_name_map(db)
    recent_alerts = [
        _serialize_alert(a, names, db).model_dump(mode="json")
        for a in all_alerts[:6]
    ]
    pending_review_items = [
        _serialize_alert(a, names, db).model_dump(mode="json")
        for a in pending_alerts_rows[:10]
    ]
    recent_incidents = [
        _serialize_incident(i, names).model_dump(mode="json")
        for i in db.query(Incident).order_by(Incident.created_at.desc()).limit(6).all()
    ]
    recent_recordings = [
        _serialize_recording(r, db).model_dump(mode="json")
        for r in rec_q.order_by(Recording.created_at.desc()).limit(8).all()
    ]
    flagged_recordings = [
        r for r in recent_recordings if r.get("detection_count", 0) > 0
    ]
    active_live_calls = [
        {
            "id": s.id,
            "session_code": s.session_code,
            "status": s.status,
            "chunks_received": s.chunks_received,
            "duration_seconds": s.duration_seconds,
            "started_at": s.started_at.isoformat() if s.started_at else None,
        }
        for s in active_live_rows
    ]
    sources = [
        AudioSourceOut.model_validate(s).model_dump(mode="json")
        for s in db.query(AudioSource).order_by(AudioSource.code.asc()).all()
    ]
    recent_audit = [
        AuditLogOut.model_validate(l).model_dump(mode="json")
        for l in db.query(AuditLog).order_by(AuditLog.created_at.desc()).limit(10).all()
    ]
    available_categories = [
        {"code": c.code, "name": c.name}
        for c in db.query(DetectionCategory).filter(DetectionCategory.code != "ROUTINE").order_by(DetectionCategory.sort_order.asc()).all()
    ]

    return {
        "metrics": {
            "total_recordings": total_recordings,
            "analysed_recordings": analysed_recordings,
            "active_live_sessions": active_live,
            "total_flagged_conversations": len(flagged_conv_ids),
            "pending_officer_reviews": pending_reviews,
            "high_priority_alerts": high_priority_alerts,
            "resolved_alerts": resolved_alerts,
            "flagged_segments": flagged_segments,
            "open_incidents": open_incidents,
        },
        "available_categories": available_categories,
        "category_distribution": category_distribution,
        "incident_category_distribution": incident_category_distribution,
        "priority_distribution": priority_distribution,
        "daily_trends": daily_trends,
        "weekly_trends": weekly_trends,
        "recent_alerts": recent_alerts,
        "pending_review_items": pending_review_items,
        "recent_flagged_conversations": flagged_recordings,
        "active_live_calls": active_live_calls,
        "recent_incidents": recent_incidents,
        "recent_recordings": recent_recordings,
        "audio_sources": sources,
        "recent_audit_logs": recent_audit,
    }


# ==============================================================================
# RECORDED AUDIO ANALYSIS
# ==============================================================================
@api_router.get("/recordings", response_model=List[RecordingOut], tags=["Recordings"])
def list_recordings(
    search: Optional[str] = None,
    status_filter: Optional[str] = Query(default=None, alias="status"),
    language: Optional[str] = Query(default=None),
    review_status: Optional[str] = Query(default=None),
    flagged_only: bool = False,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    q = db.query(Recording)
    if search and search.strip():
        terms = expand_search_terms(search.strip())
        seg_conds = [TranscriptSegment.text.ilike(f"%{t}%") for t in terms]
        matching_seg_rec_ids = (
            select(TranscriptSegment.recording_id)
            .where(
                TranscriptSegment.recording_id.isnot(None),
                or_(*seg_conds),
            )
        )
        rec_conds = [
            Recording.id.in_(matching_seg_rec_ids),
        ]
        for t in terms:
            like = f"%{t}%"
            rec_conds.extend([
                Recording.title.ilike(like),
                Recording.reference_code.ilike(like),
                Recording.facility_zone.ilike(like),
                Recording.original_filename.ilike(like),
            ])
        q = q.filter(or_(*rec_conds))
    if status_filter:
        q = q.filter(Recording.processing_status == status_filter)
    if language and language.strip() and language != "all":
        lang_code = language.split("-")[0].lower().strip()
        lang_rec_ids = (
            db.query(TranscriptSegment.recording_id)
            .filter(
                TranscriptSegment.recording_id.isnot(None),
                TranscriptSegment.language_code.ilike(f"{lang_code}%"),
            )
            .subquery()
        )
        q = q.filter(Recording.id.in_(lang_rec_ids))
    if flagged_only:
        flagged_rec_ids = (
            select(Detection.recording_id)
            .where(Detection.recording_id.isnot(None), Detection.category_code != "ROUTINE")
        )
        q = q.filter(Recording.id.in_(flagged_rec_ids))

    rows = q.order_by(Recording.created_at.desc()).all()
    items = [_serialize_recording(r, db) for r in rows]
    if review_status and review_status.strip():
        target = review_status.strip().upper()
        items = [it for it in items if it.review_status == target]
    return items


@api_router.post("/recordings/upload", response_model=RecordingDetailOut, status_code=201, tags=["Recordings"])
async def upload_recording(
    request: Request,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    title: str = Form(""),
    facility_zone: str = Form("Visitor Wing A"),
    prisoner_id: Optional[str] = Form(default=None),
    visitor_id: Optional[str] = Form(default=None),
    assignment_id: Optional[str] = Form(default=None),
    participant_label: str = Form("Unverified Participants"),
    consent_status: str = Form("AUTHORISED_RECORDING"),
    manual_transcript: str = Form(""),
    run_asr: bool = Form(True),
    language: str = Form("auto"),
    async_process: bool = Form(False),
    current_user: User = Depends(require_permissions("recordings:upload")),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    filename = file.filename or "recording.wav"
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported audio format '{ext}'. Allowed: {', '.join(sorted(ALLOWED_AUDIO_EXTENSIONS))}",
        )

    # Stream upload in 1 MB chunks so oversized uploads fail fast without exhausting RAM
    max_bytes = settings.max_upload_size_mb * 1024 * 1024
    chunks: list[bytes] = []
    total_read = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total_read += len(chunk)
        if total_read > max_bytes:
            raise HTTPException(status_code=413, detail=f"File exceeds {settings.max_upload_size_mb} MB limit.")
        chunks.append(chunk)
    if total_read == 0:
        raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")
    data = b"".join(chunks)

    # Validate actual container & decodable audio stream (rejects fake extensions, corrupt/truncated files)
    is_valid, val_err, duration_sec, sample_rate, channels, peaks = validate_audio_bytes(data, filename)
    if not is_valid:
        raise HTTPException(status_code=400, detail=val_err)

    storage = get_storage_backend()
    storage_key, sha256_hex, size_bytes = storage.save_bytes(data, filename, prefix="recordings")

    resolved_assignment_id = assignment_id.strip() if assignment_id and assignment_id.strip() else None
    resolved_prisoner = None
    if prisoner_id and prisoner_id.strip():
        pid_val = prisoner_id.strip()
        resolved_prisoner = db.query(Prisoner).filter(or_(Prisoner.id == pid_val, Prisoner.prisoner_code == pid_val)).first()
        if not resolved_prisoner:
            raise HTTPException(status_code=404, detail=f"Prisoner '{pid_val}' not found.")

    resolved_visitor = None
    if visitor_id and visitor_id.strip():
        vid_val = visitor_id.strip()
        resolved_visitor = db.query(Visitor).filter(or_(Visitor.id == vid_val, Visitor.visitor_code == vid_val)).first()
        if not resolved_visitor:
            raise HTTPException(status_code=404, detail=f"Visitor '{vid_val}' not found.")

    if resolved_assignment_id:
        asn_obj = db.query(Assignment).filter(or_(Assignment.id == resolved_assignment_id, Assignment.assignment_code == resolved_assignment_id)).first()
        if asn_obj:
            resolved_assignment_id = asn_obj.id
            if not resolved_prisoner:
                resolved_prisoner = asn_obj.prisoner
            if not resolved_visitor:
                resolved_visitor = asn_obj.visitor

    computed_label = participant_label.strip() or "Unverified Participants"
    if computed_label == "Unverified Participants" and (resolved_prisoner or resolved_visitor):
        parts = [x for x in [resolved_prisoner.full_name if resolved_prisoner else None, resolved_visitor.full_name if resolved_visitor else None] if x]
        computed_label = " & ".join(parts)

    ref_code = f"REC-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:5].upper()}"
    rec = Recording(
        reference_code=ref_code,
        title=title.strip() or Path(filename).stem.replace("_", " ").title(),
        original_filename=filename,
        storage_key=storage_key,
        content_type=file.content_type or f"audio/{ext.lstrip('.')}",
        file_size_bytes=size_bytes,
        duration_seconds=duration_sec,
        sample_rate=sample_rate,
        channels=channels,
        integrity_hash_sha256=sha256_hex,
        facility_zone=(resolved_prisoner.block_ward if (resolved_prisoner and resolved_prisoner.block_ward and facility_zone == "Visitor Wing A") else facility_zone.strip()) or "Visitor Wing A",
        prison_id=resolved_prisoner.prison_id if resolved_prisoner else None,
        prisoner_id=resolved_prisoner.id if resolved_prisoner else None,
        visitor_id=resolved_visitor.id if resolved_visitor else None,
        assignment_id=resolved_assignment_id,
        participant_label=computed_label,
        consent_status=consent_status,
        processing_status="PROCESSING",
        waveform_peaks=peaks,
        is_demo_data=False,
        uploaded_by_id=current_user.id,
        recorded_at=datetime.now(timezone.utc),
    )
    db.add(rec)
    db.flush()

    created_alerts: List[Alert] = []
    if manual_transcript.strip():
        lines = [ln.strip() for ln in manual_transcript.splitlines() if ln.strip()]
        seg_dur = (duration_sec / len(lines)) if (duration_sec > 0 and lines) else 6.0
        for idx, line in enumerate(lines):
            neighbor = _neighbor_window(lines, idx)
            _, _, alert, _ = analyze_and_persist_segment(
                db=db,
                text=line,
                start_time_sec=idx * seg_dur,
                end_time_sec=(idx + 1) * seg_dur,
                speaker_label="Speaker Unknown",
                asr_confidence=None,
                recording=rec,
                segment_index=idx,
                neighbor_context=neighbor,
                is_demo_data=False,
            )
            if alert:
                created_alerts.append(alert)
        rec.processing_status = "COMPLETED"
        rec.processing_stage = "COMPLETED"
        rec.processing_progress = 100
        rec.asr_engine_used = "manual-transcript-input"
        rec.processing_note = f"Analyzed {len(lines)} submitted transcript segment(s) with contextual classifier."
        rec.analyzed_at = datetime.now(timezone.utc)
    elif run_asr and async_process:
        rec.processing_status = "QUEUED"
        rec.processing_stage = "QUEUED"
        rec.processing_progress = 5
        rec.processing_note = "Audio stored safely. Queued for background speech-to-text & contextual AI analysis."
    elif run_asr:
        lang_arg = None if language in ("auto", "", "und") else language.split("-")[0]
        with storage.temp_decrypted_path(storage_key) as tmp_audio:
            asr_result = get_asr_adapter().transcribe_file(tmp_audio, language=lang_arg)
        rec.asr_engine_used = asr_result.engine
        rec.processing_note = asr_result.note
        if asr_result.status == "COMPLETED" and asr_result.segments:
            seg_texts_sync = [s.text for s in asr_result.segments]
            for idx, seg in enumerate(asr_result.segments):
                neighbor = _neighbor_window(seg_texts_sync, idx)
                _, _, alert, _ = analyze_and_persist_segment(
                    db=db,
                    text=seg.text,
                    start_time_sec=seg.start_time_sec,
                    end_time_sec=seg.end_time_sec,
                    speaker_label=seg.speaker_label,
                    speaker_uncertainty=seg.speaker_uncertainty,
                    asr_confidence=seg.confidence,
                    recording=rec,
                    segment_index=idx,
                    neighbor_context=neighbor,
                    source_language_code=seg.detected_language or lang_arg,
                    text_mode=seg.text_mode,
                    translated_text=seg.translated_text,
                    is_demo_data=False,
                )
                if alert:
                    created_alerts.append(alert)
            rec.processing_status = "COMPLETED"
            rec.processing_stage = "COMPLETED"
            rec.processing_progress = 100
            rec.analyzed_at = datetime.now(timezone.utc)
        else:
            rec.processing_status = asr_result.status
            rec.processing_stage = asr_result.status
            rec.processing_progress = 100
    else:
        rec.processing_status = "TRANSCRIPTION_PENDING"
        rec.processing_stage = "TRANSCRIPTION_PENDING"
        rec.processing_progress = 0
        rec.processing_note = "Audio securely stored. Automatic ASR skipped by request."

    record_audit_event(
        db,
        action="RECORDING_UPLOADED",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
        details={"reference_code": ref_code, "filename": filename, "size_bytes": size_bytes, "status": rec.processing_status},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()

    if run_asr and async_process and not manual_transcript.strip():
        background_tasks.add_task(_process_recording_background, rec.id, language, False)

    # Broadcast newly generated alerts to live subscribers
    names = _user_name_map(db)
    for alert in created_alerts:
        await alert_hub.broadcast("alert.created", _serialize_alert(alert, names).model_dump(mode="json"))

    return get_recording_detail(rec.id, request, current_user, db)


@api_router.get("/recordings/{recording_id}/status", response_model=RecordingStatusOut, tags=["Recordings"])
def get_recording_status(
    recording_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    seg_count = db.query(func.count(TranscriptSegment.id)).filter(TranscriptSegment.recording_id == rec.id).scalar() or 0
    det_count = (
        db.query(func.count(Detection.id))
        .filter(Detection.recording_id == rec.id, Detection.category_code != "ROUTINE")
        .scalar()
        or 0
    )
    return RecordingStatusOut(
        id=rec.id,
        reference_code=rec.reference_code,
        processing_status=rec.processing_status,
        processing_progress=int(rec.processing_progress or 0),
        processing_stage=rec.processing_stage or rec.processing_status,
        processing_note=rec.processing_note,
        review_status=_compute_review_status(rec.id, db),
        asr_engine_used=rec.asr_engine_used,
        detected_languages=list(rec.detected_languages or []),
        segment_count=seg_count,
        detection_count=det_count,
        analyzed_at=rec.analyzed_at,
    )


@api_router.get("/recordings/retention-policy", tags=["Recordings"])
def get_recording_retention_policy(
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    """Return active recording retention duration, access scope, and deletion/export authorisation rules."""
    setting = db.query(SystemSetting).filter(SystemSetting.key == "retention_policy").first()
    val = dict(setting.value or {}) if setting else {}
    retention_days = int(val.get("default_days") or settings.retention_days_default or 365)
    auto_purge = bool(val.get("auto_purge_enabled", False))
    storage = get_storage_backend()
    encryption_enabled = bool(getattr(storage, "encryption_enabled", False))

    return {
        "retention_days_default": retention_days,
        "auto_purge_enabled": auto_purge,
        "encryption_at_rest": encryption_enabled,
        "who_can_access_recordings": [
            "SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "SUPERVISOR",
            "CASE_OFFICER", "MONITORING_OFFICER", "OFFICER", "AUDITOR",
        ],
        "who_can_access_visitor_history": [
            "SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "SUPERVISOR",
            "CASE_OFFICER", "MONITORING_OFFICER", "OFFICER", "AUDITOR",
        ],
        "who_can_export_review_bundle": [
            "SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "SUPERVISOR",
            "CASE_OFFICER", "MONITORING_OFFICER", "OFFICER", "AUDITOR",
        ],
        "who_can_authorise_deletion": [
            "SUPER_ADMIN",
            "ADMIN",
            "Original uploading officer (only when recording is not linked to an escalated or closed case)",
        ],
        "excluded_roles": ["CONSTABLE", "ANNOTATOR", "RECORDS_OFFICER"],
        "privacy_notes": [
            f"Recordings are retained for {retention_days} days by default; automatic background purging is {'ENABLED' if auto_purge else 'DISABLED (manual admin governance only)'}.",
            "Legal advocate visits flagged as privileged are excluded from recording and AI screening by default unless explicitly permitted by facility policy.",
            "Every audio stream, integrity check, bundle export, visitor history lookup, and deletion is recorded in the immutable audit trail.",
        ],
    }


@api_router.get("/recordings/{recording_id}", response_model=RecordingDetailOut, tags=["Recordings"])
def get_recording_detail(
    recording_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    base = _serialize_recording(rec, db)
    segments = (
        db.query(TranscriptSegment)
        .filter(TranscriptSegment.recording_id == rec.id)
        .order_by(TranscriptSegment.start_time_sec.asc(), TranscriptSegment.segment_index.asc())
        .all()
    )
    detections = (
        db.query(Detection)
        .filter(Detection.recording_id == rec.id)
        .order_by(Detection.start_time_sec.asc())
        .all()
    )
    notes = (
        db.query(EvidenceNote)
        .filter(EvidenceNote.recording_id == rec.id)
        .order_by(EvidenceNote.created_at.desc())
        .all()
    )
    return RecordingDetailOut(
        **base.model_dump(),
        segments=[TranscriptSegmentOut.model_validate(s) for s in segments],
        detections=[DetectionOut.model_validate(d) for d in detections],
        evidence_notes=[EvidenceNoteOut.model_validate(n) for n in notes],
    )


@api_router.get("/recordings/{recording_id}/audio", tags=["Recordings"])
def stream_recording_audio(
    recording_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    """Protected audio streaming endpoint — decrypts, verifies SHA-256 integrity, and logs access."""
    from app.core.storage import compute_sha256_bytes

    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    if not rec.storage_key:
        raise HTTPException(status_code=404, detail="No binary audio file attached to this simulated demo record.")
    storage = get_storage_backend()
    if not storage.exists(rec.storage_key):
        raise HTTPException(status_code=404, detail="Protected audio file missing from storage vault.")

    try:
        audio_bytes = storage.read_bytes(rec.storage_key)
    except Exception:
        record_audit_event(
            db,
            action="EVIDENCE_TAMPER_DETECTED",
            resource_type="RECORDING",
            resource_id=rec.id,
            actor=current_user,
            details={"reference_code": rec.reference_code, "reason": "decryption_failed"},
            ip_address=request.client.host if request.client else None,
        )
        db.commit()
        raise HTTPException(status_code=409, detail="Evidence integrity verification failed (decryption error).")

    if rec.integrity_hash_sha256 and compute_sha256_bytes(audio_bytes).lower() != rec.integrity_hash_sha256.lower():
        record_audit_event(
            db,
            action="EVIDENCE_TAMPER_DETECTED",
            resource_type="RECORDING",
            resource_id=rec.id,
            actor=current_user,
            details={"reference_code": rec.reference_code, "reason": "sha256_mismatch"},
            ip_address=request.client.host if request.client else None,
        )
        db.commit()
        raise HTTPException(status_code=409, detail="Evidence integrity check failed: audio hash mismatch.")

    record_audit_event(
        db,
        action="EVIDENCE_AUDIO_ACCESSED",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
        details={"reference_code": rec.reference_code, "encrypted_at_rest": storage.is_encrypted(rec.storage_key)},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    safe_dl = rec.original_filename.replace('"', "_")
    return Response(
        content=audio_bytes,
        media_type=rec.content_type,
        headers={
            "Content-Disposition": f'inline; filename="{safe_dl}"',
            "Accept-Ranges": "bytes",
            "X-Content-SHA256": rec.integrity_hash_sha256 or "",
        },
    )


@api_router.post("/recordings/{recording_id}/reprocess", response_model=RecordingDetailOut, tags=["Recordings"])
async def reprocess_recording_asr(
    recording_id: str,
    request: Request,
    background_tasks: BackgroundTasks,
    language: Optional[str] = Query(default=None),
    async_process: bool = Query(default=False),
    current_user: User = Depends(require_permissions("recordings:upload")),
    db: Session = Depends(get_db),
):
    """Re-run automatic multilingual speech-to-text and contextual detection on an uploaded recording."""
    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    if not rec.storage_key:
        raise HTTPException(
            status_code=400,
            detail="Cannot run ASR on a simulated demo record with no attached audio binary.",
        )
    storage = get_storage_backend()
    if not storage.exists(rec.storage_key):
        raise HTTPException(status_code=404, detail="Audio file not found in protected storage vault.")

    if async_process:
        rec.processing_status = "QUEUED"
        rec.processing_stage = "QUEUED"
        rec.processing_progress = 5
        rec.processing_note = "Queued for background re-transcription and contextual AI analysis."
        record_audit_event(
            db,
            action="RECORDING_ASR_REPROCESS_QUEUED",
            resource_type="RECORDING",
            resource_id=rec.id,
            actor=current_user,
            details={"language": language or "auto", "async": True},
            ip_address=request.client.host if request.client else None,
        )
        db.commit()
        background_tasks.add_task(_process_recording_background, rec.id, language, True)
        return get_recording_detail(rec.id, request, current_user, db)
    lang_arg = None if (not language or language in ("auto", "und")) else language.split("-")[0]
    with storage.temp_decrypted_path(rec.storage_key) as tmp_audio:
        asr_result = get_asr_adapter().transcribe_file(tmp_audio, language=lang_arg)
    rec.asr_engine_used = asr_result.engine
    rec.processing_note = asr_result.note

    created_alerts: List[Alert] = []
    if asr_result.status == "COMPLETED" and asr_result.segments:
        # Preserve human-reviewed alerts and incidents! Only remove unreviewed NEW/PENDING records
        # linked to this recording before inserting fresh segments & detections.
        db.query(Incident).filter(
            Incident.recording_id == rec.id,
            Incident.is_auto_generated == True,  # noqa: E712
            Incident.status == "PENDING_REVIEW",
        ).delete(synchronize_session=False)
        db.query(Alert).filter(
            Alert.recording_id == rec.id,
            Alert.status == "NEW",
        ).delete(synchronize_session=False)
        # Detach any remaining reviewed alerts' FK to old detections before replacing detections
        remaining_det_ids = {
            a.detection_id for a in db.query(Alert).filter(Alert.recording_id == rec.id).all() if a.detection_id
        }
        del_det_q = db.query(Detection).filter(Detection.recording_id == rec.id)
        if remaining_det_ids:
            del_det_q = del_det_q.filter(~Detection.id.in_(remaining_det_ids))
        del_det_q.delete(synchronize_session=False)
        # Detach segment references from any retained reviewed detections
        if remaining_det_ids:
            db.query(Detection).filter(Detection.id.in_(remaining_det_ids)).update(
                {Detection.segment_id: None}, synchronize_session=False
            )
        db.query(TranscriptSegment).filter(TranscriptSegment.recording_id == rec.id).delete(synchronize_session=False)
        rec.detected_languages = []
        db.flush()

        seg_texts_re = [s.text for s in asr_result.segments]
        for idx, seg in enumerate(asr_result.segments):
            neighbor = _neighbor_window(seg_texts_re, idx)
            _, _, alert, _ = analyze_and_persist_segment(
                db=db,
                text=seg.text,
                start_time_sec=seg.start_time_sec,
                end_time_sec=seg.end_time_sec,
                speaker_label=seg.speaker_label,
                speaker_uncertainty=seg.speaker_uncertainty,
                asr_confidence=seg.confidence,
                recording=rec,
                segment_index=idx,
                neighbor_context=neighbor,
                source_language_code=seg.detected_language or lang_arg,
                text_mode=seg.text_mode,
                translated_text=seg.translated_text,
                is_demo_data=rec.is_demo_data,
            )
            if alert:
                created_alerts.append(alert)
        rec.processing_status = "COMPLETED"
        rec.analyzed_at = datetime.now(timezone.utc)
    else:
        # Never silently replace existing original transcripts when ASR fails or returns 0 segments!
        existing_seg_cnt = db.query(func.count(TranscriptSegment.id)).filter(TranscriptSegment.recording_id == rec.id).scalar() or 0
        if existing_seg_cnt == 0:
            rec.processing_status = asr_result.status
        else:
            rec.processing_note = f"{asr_result.note} (Preserved {existing_seg_cnt} existing transcript segment(s).)"

    record_audit_event(
        db,
        action="RECORDING_ASR_REPROCESSED",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
        details={"status": rec.processing_status, "engine": rec.asr_engine_used, "segments": len(asr_result.segments)},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()

    names = _user_name_map(db)
    for alert in created_alerts:
        await alert_hub.broadcast("alert.created", _serialize_alert(alert, names).model_dump(mode="json"))

    return get_recording_detail(rec.id, request, current_user, db)


@api_router.delete("/recordings/{recording_id}", status_code=204, tags=["Recordings"])
def delete_recording(
    recording_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("recordings:upload")),
    db: Session = Depends(get_db),
):
    """Delete a recording and its protected vault file (Admin or uploader only)."""
    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    is_admin = "*" in (current_user.role.permissions or [])
    if not is_admin and rec.uploaded_by_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only administrators or the uploading officer may delete this recording.")
    if not is_admin:
        protected_case = (
            db.query(Incident)
            .filter(
                Incident.recording_id == rec.id,
                Incident.status.in_(["ESCALATED", "CLOSED_ACTION_TAKEN", "CLOSED_NO_ISSUE", "FALSE_POSITIVE"]),
            )
            .first()
        )
        if protected_case:
            raise HTTPException(
                status_code=403,
                detail="Recordings linked to escalated or closed cases can only be deleted by a system administrator.",
            )

    if rec.storage_key:
        try:
            get_storage_backend().delete(rec.storage_key)
        except Exception:
            pass

    db.query(Incident).filter(Incident.recording_id == rec.id).delete(synchronize_session=False)
    db.query(Alert).filter(Alert.recording_id == rec.id).delete(synchronize_session=False)
    ref_code = rec.reference_code
    db.delete(rec)
    record_audit_event(
        db,
        action="RECORDING_DELETED",
        resource_type="RECORDING",
        resource_id=recording_id,
        actor=current_user,
        details={"reference_code": ref_code},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    return None


@api_router.post("/recordings/{recording_id}/link-assignment", response_model=RecordingOut, tags=["Recordings"])
def link_recording_to_assignment(
    recording_id: str,
    assignment_id: str = Query(...),
    current_user: User = Depends(require_permissions("recordings:upload")),
    db: Session = Depends(get_db),
):
    """Link an uploaded recording directly to a booked Visit Assignment (ASN-...)."""
    from app.models.entities import Assignment

    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    asn = (
        db.query(Assignment)
        .filter((Assignment.id == assignment_id) | (Assignment.assignment_code == assignment_id))
        .first()
    )
    if not asn:
        raise HTTPException(status_code=404, detail="Visit assignment not found.")
    rec.assignment_id = asn.id
    rec.prisoner_id = rec.prisoner_id or asn.prisoner_id
    rec.visitor_id = rec.visitor_id or asn.visitor_id
    record_audit_event(
        db,
        action="RECORDING_LINKED_TO_VISIT",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
        details={"assignment_id": asn.id, "assignment_code": asn.assignment_code},
    )
    db.commit()
    db.refresh(rec)
    return _serialize_recording(rec, db)


@api_router.post("/recordings/{recording_id}/verify-integrity", tags=["Recordings"])
def verify_recording_integrity(
    recording_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    if not rec.storage_key:
        return {"verified": False, "reason": "Simulated demo record has no attached binary file.", "expected_sha256": rec.integrity_hash_sha256}
    verified = get_storage_backend().verify_integrity(rec.storage_key, rec.integrity_hash_sha256)
    record_audit_event(
        db,
        action="INTEGRITY_VERIFIED",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
        details={"verified": verified},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    return {"verified": verified, "expected_sha256": rec.integrity_hash_sha256, "checked_at": datetime.now(timezone.utc).isoformat()}


@api_router.post("/recordings/{recording_id}/integrity-demo", tags=["Recordings"])
def run_integrity_tamper_demo(
    recording_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    """Non-destructive integrity demonstration: alters a temporary in-memory copy while leaving original vault file untouched."""
    from app.core.storage import compute_sha256_bytes

    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    if not rec.storage_key:
        raise HTTPException(status_code=400, detail="Simulated demo record has no attached binary audio file.")

    storage = get_storage_backend()
    if not storage.exists(rec.storage_key):
        raise HTTPException(status_code=404, detail="Protected audio file missing from storage vault.")

    original_bytes = storage.read_bytes(rec.storage_key)
    original_sha256 = compute_sha256_bytes(original_bytes)
    original_verified = bool(
        rec.integrity_hash_sha256
        and original_sha256.lower() == rec.integrity_hash_sha256.lower()
    )

    # Create an isolated in-memory modified copy (1-byte flip at end) — NEVER write to vault
    tampered = bytearray(original_bytes)
    if len(tampered) > 0:
        tampered[-1] ^= 0xFF
    else:
        tampered.extend(b"\x01")
    tampered_bytes = bytes(tampered)
    tampered_sha256 = compute_sha256_bytes(tampered_bytes)
    tampered_verified = bool(
        rec.integrity_hash_sha256
        and tampered_sha256.lower() == rec.integrity_hash_sha256.lower()
    )

    # Confirm original vault file remains intact after demo
    original_untouched = storage.verify_integrity(rec.storage_key, rec.integrity_hash_sha256)

    record_audit_event(
        db,
        action="INTEGRITY_DEMO_EXECUTED",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
        details={
            "reference_code": rec.reference_code,
            "original_verified": original_verified,
            "tampered_copy_verified": tampered_verified,
            "original_untouched": original_untouched,
        },
        ip_address=request.client.host if request.client else None,
    )
    db.commit()

    return {
        "recording_id": rec.id,
        "reference_code": rec.reference_code,
        "expected_sha256": rec.integrity_hash_sha256,
        "original_sha256": original_sha256,
        "original_verified": original_verified,
        "tampered_copy_sha256": tampered_sha256,
        "tampered_copy_verified": tampered_verified,
        "bytes_changed_in_demo_copy": 1,
        "original_untouched": original_untouched,
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "limits_explanation": (
            "SHA-256 verifies that the stored audio bytes have not changed since ingestion into the PRISON360 vault. "
            "It does not independently prove authenticity before upload, speaker identity, or legal chain-of-custody outside the system."
        ),
    }


@api_router.post("/recordings/{recording_id}/analyze-text", tags=["Recordings"])
async def add_and_analyze_segment(
    recording_id: str,
    payload: AnalyzeTextRequest,
    current_user: User = Depends(require_permissions("recordings:upload")),
    db: Session = Depends(get_db),
):
    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    idx = db.query(func.count(TranscriptSegment.id)).filter(TranscriptSegment.recording_id == rec.id).scalar() or 0
    recent_rows = (
        db.query(TranscriptSegment.text)
        .filter(TranscriptSegment.recording_id == rec.id)
        .order_by(TranscriptSegment.segment_index.desc())
        .limit(2)
        .all()
    )
    neighbor_ctx = " | ".join(r[0].strip() for r in reversed(recent_rows) if r[0] and r[0].strip())
    try:
        seg, det, alert, inc = analyze_and_persist_segment(
            db=db,
            text=payload.text,
            start_time_sec=payload.start_time_sec,
            end_time_sec=payload.end_time_sec,
            speaker_label=payload.speaker_label,
            asr_confidence=None,
            recording=rec,
            segment_index=idx,
            neighbor_context=neighbor_ctx,
            is_demo_data=rec.is_demo_data,
        )
    except Exception as exc:
        db.rollback()
        rec.processing_status = "FAILED"
        rec.processing_note = f"AI analysis failed: {exc}"
        db.commit()
        raise HTTPException(status_code=503, detail=f"AI analysis failed: {exc}") from exc
    rec.processing_status = "COMPLETED"
    rec.analyzed_at = datetime.now(timezone.utc)
    record_audit_event(
        db,
        action="SEGMENT_ANALYZED",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
        details={"segment_id": seg.id, "category": det.category_code},
    )
    db.commit()
    names = _user_name_map(db)
    if alert:
        await alert_hub.broadcast("alert.created", _serialize_alert(alert, names).model_dump(mode="json"))
    return {
        "segment": TranscriptSegmentOut.model_validate(seg).model_dump(mode="json"),
        "detection": DetectionOut.model_validate(det).model_dump(mode="json"),
        "alert": _serialize_alert(alert, names).model_dump(mode="json") if alert else None,
        "incident": _serialize_incident(inc, names).model_dump(mode="json") if inc else None,
    }


@api_router.post("/recordings/{recording_id}/investigate", tags=["Recordings"])
async def investigate_recording_full_context(
    recording_id: str,
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    """Run Sarvam 105B full-context multi-turn investigation across the entire recording."""
    from app.services.sarvam_investigator import investigate_and_apply_recording

    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    report = await run_in_threadpool(investigate_and_apply_recording, db, rec, current_user)
    if report.new_alerts_created > 0:
        names = _user_name_map(db)
        new_als = (
            db.query(Alert)
            .filter(Alert.recording_id == rec.id)
            .order_by(Alert.created_at.desc())
            .limit(report.new_alerts_created)
            .all()
        )
        for al in new_als:
            await alert_hub.broadcast("alert.created", _serialize_alert(al, names).model_dump(mode="json"))
    return report.model_dump(mode="json")


@api_router.get("/recordings/{recording_id}/investigation", tags=["Recordings"])
def get_recording_investigation(
    recording_id: str,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    """Return the latest saved full-context Sarvam AI investigation report for a recording."""
    from app.services.sarvam_investigator import get_latest_recording_investigation

    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    return get_latest_recording_investigation(db, rec.id)


@api_router.post("/recordings/{recording_id}/notes", response_model=EvidenceNoteOut, tags=["Evidence"])
def add_evidence_note(
    recording_id: str,
    payload: EvidenceNoteCreate,
    current_user: User = Depends(require_permissions("alerts:manage")),
    db: Session = Depends(get_db),
):
    rec = db.query(Recording).filter(Recording.id == recording_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found.")
    note = EvidenceNote(
        recording_id=rec.id,
        author_id=current_user.id,
        author_name=current_user.full_name,
        note=payload.note.strip(),
    )
    db.add(note)
    record_audit_event(
        db,
        action="EVIDENCE_NOTE_ADDED",
        resource_type="RECORDING",
        resource_id=rec.id,
        actor=current_user,
    )
    db.commit()
    db.refresh(note)
    return EvidenceNoteOut.model_validate(note)


# ==============================================================================
# TRANSCRIPT EXPLORER
# ==============================================================================
@api_router.get("/transcripts/search", tags=["Transcripts"])
def search_transcripts(
    q: Optional[str] = None,
    language: Optional[str] = None,
    category: Optional[str] = None,
    recording_id: Optional[str] = None,
    flagged_only: bool = False,
    current_user: User = Depends(require_permissions("recordings:view")),
    db: Session = Depends(get_db),
):
    query = db.query(TranscriptSegment)
    if q:
        terms = expand_search_terms(q.strip())
        query = query.filter(or_(*[TranscriptSegment.text.ilike(f"%{t}%") for t in terms]))
    if language:
        query = query.filter(TranscriptSegment.language_code == language)
    if recording_id:
        query = query.filter(TranscriptSegment.recording_id == recording_id)
    if flagged_only:
        query = query.filter(TranscriptSegment.is_flagged == True)  # noqa: E712

    segments = query.order_by(TranscriptSegment.created_at.desc()).limit(150).all()
    rec_map = {r.id: r for r in db.query(Recording).all()}
    det_by_seg = {}
    for d in db.query(Detection).all():
        if d.segment_id:
            det_by_seg[d.segment_id] = d

    results = []
    for s in segments:
        det = det_by_seg.get(s.id)
        if category and (not det or det.category_code != category):
            continue
        rec = rec_map.get(s.recording_id) if s.recording_id else None
        results.append({
            **TranscriptSegmentOut.model_validate(s).model_dump(mode="json"),
            "recording_title": rec.title if rec else None,
            "recording_ref": rec.reference_code if rec else None,
            "is_demo_data": rec.is_demo_data if rec else False,
            "detection_category": det.category_code if det else "ROUTINE",
            "detection_category_name": det.category_name if det else "Routine Communication",
            "detection_priority": det.priority if det else "INFO",
            "context_classification": det.context_classification if det else "ROUTINE_CONTEXT",
            "explanation": det.explanation if det else "",
        })
    return results


# ==============================================================================
# AI INTELLIGENCE SANDBOX & DETECTIONS
# ==============================================================================
@api_router.get("/detections", response_model=List[DetectionOut], tags=["AI Intelligence"])
def list_detections(
    category: Optional[str] = None,
    include_routine: bool = False,
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    q = db.query(Detection)
    if not include_routine:
        q = q.filter(Detection.category_code != "ROUTINE")
    if category:
        q = q.filter(Detection.category_code == category)
    return [DetectionOut.model_validate(d) for d in q.order_by(Detection.created_at.desc()).limit(120).all()]


@api_router.post("/intelligence/evaluate-text", tags=["AI Intelligence"])
def evaluate_text_contextual(
    payload: AnalyzeTextRequest,
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    """Non-persistent interactive contextual analysis endpoint for testing Kannada/English/Hindi text."""
    lang = identify_segment_language(payload.text)
    try:
        classifier = get_contextual_classifier()
        if classifier is None:
            raise RuntimeError("No contextual classifier configured.")
        result = classifier.classify_segment(
            text=payload.text,
            language_code=lang.code,
            db=db,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"AI analysis model failed or is unavailable: {exc}",
        ) from exc
    return {
        "input_text": payload.text,
        "language": {
            "code": lang.code,
            "label": lang.label,
            "confidence": lang.confidence,
            "script_breakdown": lang.script_breakdown,
        },
        "classification": {
            "category_code": result.category_code,
            "category_name": result.category_name,
            "priority": result.priority,
            "context_classification": result.context_classification,
            "confidence": result.confidence,
            "explanation": result.explanation,
            "matched_signals": result.matched_signals,
            "should_alert": result.should_alert,
            "should_create_incident": result.should_create_incident,
            "model_name": result.model_name,
            "config_version": result.config_version,
        },
    }


# ==============================================================================
# ALERTS
# ==============================================================================
@api_router.get("/alerts", response_model=List[AlertOut], tags=["Alerts"])
def list_alerts(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    priority: Optional[str] = None,
    category: Optional[str] = None,
    search: Optional[str] = None,
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    q = db.query(Alert)
    if status_filter:
        q = q.filter(Alert.status == status_filter)
    if priority:
        q = q.filter(Alert.priority == priority)
    if category:
        q = q.filter(Alert.category_code == category)
    if search:
        like = f"%{search.strip()}%"
        q = q.filter(or_(Alert.alert_code.ilike(like), Alert.summary.ilike(like), Alert.excerpt.ilike(like)))
    names = _user_name_map(db)
    return [_serialize_alert(a, names, db) for a in q.order_by(Alert.created_at.desc()).all()]


@api_router.get("/alerts/{alert_id}", response_model=AlertOut, tags=["Alerts"])
def get_alert_detail(
    alert_id: str,
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    alert = db.query(Alert).filter(Alert.id == alert_id).first()
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found.")
    return _serialize_alert(alert, _user_name_map(db), db)


@api_router.patch("/alerts/{alert_id}", response_model=AlertOut, tags=["Alerts"])
async def update_alert(
    alert_id: str,
    payload: AlertUpdateRequest,
    current_user: User = Depends(require_permissions("alerts:manage")),
    db: Session = Depends(get_db),
):
    alert = db.query(Alert).filter(Alert.id == alert_id).first()
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found.")
    history = list(alert.history or [])
    names = _user_name_map(db)
    now = datetime.now(timezone.utc)
    if payload.status:
        reason_text = (payload.officer_remarks or "").strip()
        if len(reason_text) < 3:
            raise HTTPException(
                status_code=400,
                detail="A short reason (at least 3 characters) is required for your review decision.",
            )
        target_status = payload.status.strip().upper()
        alert.status = target_status
        if target_status in ("CONFIRMED", "ACKNOWLEDGED") and not alert.acknowledged_at:
            alert.acknowledged_at = now
        if target_status in ("CONFIRMED", "RESOLVED", "FALSE_POSITIVE", "DISMISSED"):
            alert.resolved_at = now
        det = db.query(Detection).filter(Detection.id == alert.detection_id).first()
        if det:
            det.review_status = target_status
        history.append({
            "officer_id": current_user.id,
            "actor": current_user.full_name,
            "decision": target_status,
            "action": f"STATUS_{target_status}",
            "reason": reason_text,
            "note": reason_text,
            "timestamp": now.isoformat(),
        })
        alert.officer_remarks = reason_text
    if payload.assigned_to_id is not None and payload.assigned_to_id != (alert.assigned_to_id or ""):
        old_assignee = names.get(alert.assigned_to_id, "Unassigned") if alert.assigned_to_id else "Unassigned"
        alert.assigned_to_id = payload.assigned_to_id or None
        new_assignee = names.get(alert.assigned_to_id, "Unassigned") if alert.assigned_to_id else "Unassigned"
        history.append({
            "timestamp": now.isoformat(),
            "actor": current_user.full_name,
            "action": "ASSIGNED",
            "note": f"Assigned review from {old_assignee} to {new_assignee}.",
        })
    if payload.officer_remarks is not None:
        alert.officer_remarks = payload.officer_remarks
    alert.history = history
    record_audit_event(
        db,
        action="ALERT_UPDATED",
        resource_type="ALERT",
        resource_id=alert.id,
        actor=current_user,
        details={"status": alert.status, "alert_code": alert.alert_code, "assigned_to_id": alert.assigned_to_id},
    )
    db.commit()
    db.refresh(alert)
    out = _serialize_alert(alert, names, db)
    await alert_hub.broadcast("alert.updated", out.model_dump(mode="json"))
    return out


# ==============================================================================
# INCIDENTS
# ==============================================================================
@api_router.get("/incidents", response_model=List[IncidentOut], tags=["Incidents"])
def list_incidents(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    priority: Optional[str] = None,
    current_user: User = Depends(require_permissions("incidents:view")),
    db: Session = Depends(get_db),
):
    q = db.query(Incident)
    if status_filter:
        q = q.filter(Incident.status == status_filter)
    if priority:
        q = q.filter(Incident.priority == priority)
    names = _user_name_map(db)
    return [_serialize_incident(i, names) for i in q.order_by(Incident.created_at.desc()).all()]


@api_router.get("/incidents/{incident_id}", response_model=IncidentOut, tags=["Incidents"])
def get_incident(
    incident_id: str,
    current_user: User = Depends(require_permissions("incidents:view")),
    db: Session = Depends(get_db),
):
    inc = db.query(Incident).filter(Incident.id == incident_id).first()
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found.")
    return _serialize_incident(inc, _user_name_map(db))


@api_router.patch("/incidents/{incident_id}", response_model=IncidentOut, tags=["Incidents"])
def update_incident(
    incident_id: str,
    payload: IncidentUpdateRequest,
    current_user: User = Depends(require_permissions("incidents:manage")),
    db: Session = Depends(get_db),
):
    inc = db.query(Incident).filter(Incident.id == incident_id).first()
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found.")
    history = list(inc.review_history or [])
    now_dt = datetime.now(timezone.utc)
    now_iso = now_dt.isoformat()
    role_code = current_user.role.code if current_user.role else "OFFICER"

    if payload.status and payload.status != inc.status:
        old = inc.status
        new_status = payload.status
        closing_statuses = ("CLOSED_ACTION_TAKEN", "CLOSED_NO_ISSUE", "FALSE_POSITIVE")

        if old == "ESCALATED" and new_status in closing_statuses:
            note_txt = (payload.officer_remarks or "").strip()
            if len(note_txt) < 3:
                raise HTTPException(
                    status_code=400,
                    detail="Please enter closure approval remarks (at least 3 characters) when closing an escalated case.",
                )
            escalator_id = inc.escalated_by_id
            if not escalator_id:
                for entry in reversed(history):
                    if entry.get("action") == "STATUS_ESCALATED" and entry.get("actor_id"):
                        escalator_id = str(entry["actor_id"])
                        break
            if escalator_id and escalator_id == current_user.id:
                raise HTTPException(
                    status_code=403,
                    detail="Escalated cases require a second authorised officer to approve closure. The escalating officer cannot approve closure alone.",
                )
            inc.closure_approved_by_id = current_user.id
            inc.closure_approved_at = now_dt
            inc.closure_note = note_txt

        if new_status == "ESCALATED":
            inc.escalated_by_id = current_user.id
            inc.escalated_at = now_dt
            inc.escalation_note = (payload.officer_remarks or "Escalated for second-officer closure approval.").strip()

        inc.status = new_status
        history.append({
            "timestamp": now_iso,
            "actor": current_user.full_name,
            "actor_id": current_user.id,
            "actor_role": role_code,
            "action": f"STATUS_{new_status}",
            "decision": new_status,
            "note": payload.officer_remarks or f"Updated from {old} to {new_status}.",
        })
    if payload.assigned_to_id is not None:
        inc.assigned_to_id = payload.assigned_to_id or None
    if payload.officer_remarks is not None:
        inc.officer_remarks = payload.officer_remarks
    inc.review_history = history
    record_audit_event(
        db,
        action="INCIDENT_UPDATED",
        resource_type="INCIDENT",
        resource_id=inc.id,
        actor=current_user,
        details={
            "reference_code": inc.reference_code,
            "status": inc.status,
            "escalated_by_id": inc.escalated_by_id,
            "closure_approved_by_id": inc.closure_approved_by_id,
        },
    )
    db.commit()
    db.refresh(inc)
    return _serialize_incident(inc, _user_name_map(db))


# ==============================================================================
# LIVE MONITORING
# ==============================================================================
@api_router.get("/live/sessions", response_model=List[LiveSessionOut], tags=["Live Monitoring"])
def list_live_sessions(current_user: User = Depends(require_permissions("live:monitor")), db: Session = Depends(get_db)):
    return [LiveSessionOut.model_validate(s) for s in db.query(LiveSession).order_by(LiveSession.started_at.desc()).limit(25).all()]


@api_router.post("/live/sessions", response_model=LiveSessionOut, status_code=201, tags=["Live Monitoring"])
def start_live_session(
    payload: LiveSessionCreate,
    current_user: User = Depends(require_permissions("live:monitor")),
    db: Session = Depends(get_db),
):
    if not payload.consent_confirmed:
        raise HTTPException(
            status_code=400,
            detail="Explicit confirmation of authorised/consented audio source is required before live monitoring.",
        )
    # Protected legal communications MUST NOT be routed into monitoring
    if payload.contact_id:
        from app.models.entities import ApprovedContact
        contact = db.query(ApprovedContact).filter(ApprovedContact.id == payload.contact_id).first()
        if contact and contact.is_legal_privileged:
            record_audit_event(
                db,
                action="LIVE_SESSION_BLOCKED_PRIVILEGED_LEGAL",
                resource_type="APPROVED_CONTACT",
                resource_id=contact.id,
                actor=current_user,
                details={"prisoner_id": payload.prisoner_id},
            )
            db.commit()
            raise HTTPException(
                status_code=403,
                detail="Privileged legal communications are protected and must not be routed into monitoring.",
            )
    code = f"LIVE-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:5].upper()}"
    session = LiveSession(
        session_code=code,
        source_id=payload.source_id,
        prison_id=payload.prison_id,
        prisoner_id=payload.prisoner_id,
        visitor_id=payload.visitor_id,
        contact_id=payload.contact_id,
        operator_id=current_user.id,
        status="CONNECTING",
        consent_confirmed=True,
        notes=payload.notes,
        is_demo_data=False,
    )
    db.add(session)
    record_audit_event(
        db,
        action="LIVE_SESSION_STARTED",
        resource_type="LIVE_SESSION",
        resource_id=session.id,
        actor=current_user,
        details={"session_code": code, "source_id": payload.source_id},
    )
    db.commit()
    db.refresh(session)
    return LiveSessionOut.model_validate(session)


@api_router.post("/live/sessions/{session_id}/stop", response_model=LiveSessionOut, tags=["Live Monitoring"])
def stop_live_session(
    session_id: str,
    current_user: User = Depends(require_permissions("live:monitor")),
    db: Session = Depends(get_db),
):
    session = db.query(LiveSession).filter(LiveSession.id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Live session not found.")
    session.status = "STOPPED"
    session.ended_at = datetime.now(timezone.utc)
    record_audit_event(
        db,
        action="LIVE_SESSION_STOPPED",
        resource_type="LIVE_SESSION",
        resource_id=session.id,
        actor=current_user,
        details={"session_code": session.session_code, "chunks_received": session.chunks_received},
    )
    db.commit()
    db.refresh(session)
    return LiveSessionOut.model_validate(session)


@api_router.post("/live/sessions/{session_id}/transcribe-chunk", tags=["Live Monitoring"])
async def transcribe_live_chunk(
    session_id: str,
    file: UploadFile = File(...),
    language: str = Form("auto"),
    start_time_sec: float = Form(0.0),
    current_user: User = Depends(require_permissions("live:monitor")),
    db: Session = Depends(get_db),
):
    """Transcribe a live browser audio chunk locally via faster-whisper (works in ALL browsers including Brave)."""
    import tempfile

    session = db.query(LiveSession).filter(LiveSession.id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Live session not found.")

    data = await file.read()
    if len(data) < 200:
        active_provider = get_asr_adapter().status_info().get("provider", "asr")
        return {"status": "SKIPPED", "engine": active_provider, "items": []}

    ext = Path(file.filename or "chunk.webm").suffix.lower() or ".webm"
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
            tmp.write(data)
            tmp_path = Path(tmp.name)

        lang_arg = None if language in ("auto", "", "und") else language.split("-")[0]
        asr_res = get_asr_adapter().transcribe_file(tmp_path, language=lang_arg)
    finally:
        if tmp_path and tmp_path.exists():
            try:
                tmp_path.unlink()
            except Exception:
                pass

    if asr_res.status != "COMPLETED":
        return {"status": asr_res.status, "engine": asr_res.engine, "note": asr_res.note, "items": []}

    session.chunks_received += 1
    session.bytes_received += len(data)
    session.status = "PROCESSING"

    idx = db.query(func.count(TranscriptSegment.id)).filter(TranscriptSegment.live_session_id == session.id).scalar() or 0
    names = _user_name_map(db)
    items = []
    created_alerts: List[Alert] = []

    recent_db_rows = (
        db.query(TranscriptSegment.text)
        .filter(TranscriptSegment.live_session_id == session.id)
        .order_by(TranscriptSegment.segment_index.desc())
        .limit(2)
        .all()
    )
    prior_db_texts = [r[0].strip() for r in reversed(recent_db_rows) if r[0] and r[0].strip()]
    chunk_texts = [s.text for s in asr_res.segments]
    combined_texts = prior_db_texts + chunk_texts
    prior_offset = len(prior_db_texts)

    for local_i, seg_data in enumerate(asr_res.segments):
        txt = seg_data.text.strip()
        if not txt:
            continue
        neighbor = _neighbor_window(combined_texts, prior_offset + local_i)
        seg, det, alert, inc = analyze_and_persist_segment(
            db=db,
            text=txt,
            start_time_sec=start_time_sec + seg_data.start_time_sec,
            end_time_sec=start_time_sec + seg_data.end_time_sec,
            speaker_label=seg_data.speaker_label,
            speaker_uncertainty=seg_data.speaker_uncertainty,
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
        if alert:
            created_alerts.append(alert)
        items.append({
            "segment": TranscriptSegmentOut.model_validate(seg).model_dump(mode="json"),
            "detection": DetectionOut.model_validate(det).model_dump(mode="json"),
            "alert": _serialize_alert(alert, names).model_dump(mode="json") if alert else None,
        })

    db.commit()
    for alert in created_alerts:
        await alert_hub.broadcast("alert.created", _serialize_alert(alert, names).model_dump(mode="json"))

    return {"status": "COMPLETED", "engine": asr_res.engine, "items": items}


@api_router.post("/live/sessions/{session_id}/segment", tags=["Live Monitoring"])
async def submit_live_segment(
    session_id: str,
    payload: AnalyzeTextRequest,
    current_user: User = Depends(require_permissions("live:monitor")),
    db: Session = Depends(get_db),
):
    """Ingest a live transcript segment (e.g. from browser speech preview or authorised feed) and run contextual AI."""
    session = db.query(LiveSession).filter(LiveSession.id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Live session not found.")
    idx = db.query(func.count(TranscriptSegment.id)).filter(TranscriptSegment.live_session_id == session.id).scalar() or 0
    recent_rows = (
        db.query(TranscriptSegment.text)
        .filter(TranscriptSegment.live_session_id == session.id)
        .order_by(TranscriptSegment.segment_index.desc())
        .limit(2)
        .all()
    )
    neighbor_ctx = " | ".join(r[0].strip() for r in reversed(recent_rows) if r[0] and r[0].strip())
    seg, det, alert, inc = analyze_and_persist_segment(
        db=db,
        text=payload.text,
        start_time_sec=payload.start_time_sec,
        end_time_sec=payload.end_time_sec,
        speaker_label=payload.speaker_label,
        asr_confidence=None,
        live_session=session,
        segment_index=idx,
        neighbor_context=neighbor_ctx,
        is_demo_data=False,
    )
    db.commit()
    names = _user_name_map(db)
    if alert:
        await alert_hub.broadcast("alert.created", _serialize_alert(alert, names).model_dump(mode="json"))
    return {
        "segment": TranscriptSegmentOut.model_validate(seg).model_dump(mode="json"),
        "detection": DetectionOut.model_validate(det).model_dump(mode="json"),
        "alert": _serialize_alert(alert, names).model_dump(mode="json") if alert else None,
        "incident": _serialize_incident(inc, names).model_dump(mode="json") if inc else None,
    }


def _ws_user_has_permission(token: Optional[str], required_perm: str) -> bool:
    if not token:
        return False
    try:
        payload = decode_access_token(token)
    except HTTPException:
        return False
    user_id = payload.get("sub")
    if not user_id:
        return False
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.id == user_id).first()
        if not user or not user.is_active or not user.role:
            return False
        perms = set(user.role.permissions or [])
        return "*" in perms or required_perm in perms
    finally:
        db.close()


@ws_router.websocket("/ws/alerts")
async def websocket_alerts(websocket: WebSocket, token: Optional[str] = Query(default=None)):
    """Authenticated WebSocket stream for real-time alert notifications."""
    if not token:
        await websocket.close(code=4401)
        return
    try:
        tok_payload = decode_access_token(token)
        user_id = tok_payload.get("sub")
        db = SessionLocal()
        try:
            u = db.query(User).filter(User.id == user_id).first() if user_id else None
            perms = get_user_permissions(u)
            if not u or not u.is_active or not ("*" in perms or "alerts:view" in perms or "dashboard:view" in perms):
                await websocket.close(code=4403)
                return
        finally:
            db.close()
    except HTTPException:
        await websocket.close(code=4401)
        return
    if not _ws_user_has_permission(token, "alerts:view"):
        await websocket.close(code=4403)
        return

    await alert_hub.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        alert_hub.disconnect(websocket)
    except Exception:
        alert_hub.disconnect(websocket)


@ws_router.websocket("/ws/live/{session_id}")
async def websocket_live_audio(websocket: WebSocket, session_id: str, token: Optional[str] = Query(default=None)):
    """Receives authorised browser MediaDevices binary audio chunks and reports real connection/stream status."""
    if not token:
        await websocket.close(code=4401)
        return
    try:
        tok_payload = decode_access_token(token)
        user_id = tok_payload.get("sub")
        db = SessionLocal()
        try:
            u = db.query(User).filter(User.id == user_id).first() if user_id else None
            perms = get_user_permissions(u)
            if not u or not u.is_active or not ("*" in perms or "alerts:view" in perms or "dashboard:view" in perms):
                await websocket.close(code=4403)
                return
        finally:
            db.close()
    except HTTPException:
        await websocket.close(code=4401)
        return
    if not _ws_user_has_permission(token, "live:monitor"):
        await websocket.close(code=4403)
        return

    await websocket.accept()
    db = SessionLocal()
    try:
        session = db.query(LiveSession).filter(LiveSession.id == session_id).first()
        if not session:
            await websocket.send_json({"type": "status", "status": "INTERRUPTED", "message": "Live session not found."})
            await websocket.close(code=4404)
            return

        session.status = "WAITING"
        db.commit()
        await websocket.send_json({
            "type": "status",
            "status": "WAITING",
            "message": "WebSocket connected. Waiting for browser microphone audio chunks.",
        })

        while True:
            msg = await websocket.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            raw_bytes = msg.get("bytes")
            if raw_bytes:
                session.chunks_received += 1
                session.bytes_received += len(raw_bytes)
                session.status = "RECEIVING"
                session.duration_seconds = round(session.chunks_received * 1.0, 1)
                if session.chunks_received % 3 == 0:
                    db.commit()
                await websocket.send_json({
                    "type": "ack",
                    "status": "RECEIVING",
                    "chunks_received": session.chunks_received,
                    "bytes_received": session.bytes_received,
                    "message": "Receiving live audio stream. Real-time server ASR requires cached local Whisper weights.",
                })
            elif msg.get("text"):
                if msg["text"] == "stop":
                    session.status = "STOPPED"
                    session.ended_at = datetime.now(timezone.utc)
                    db.commit()
                    await websocket.send_json({"type": "status", "status": "STOPPED", "message": "Monitoring stopped."})
                    break
    except WebSocketDisconnect:
        pass
    finally:
        try:
            session = db.query(LiveSession).filter(LiveSession.id == session_id).first()
            if session and session.status != "STOPPED":
                session.status = "INTERRUPTED"
                session.ended_at = datetime.now(timezone.utc)
                db.commit()
        except Exception:
            pass
        db.close()


# ==============================================================================
# REPORTS & ANALYTICS
# ==============================================================================
@api_router.get("/reports/analytics", tags=["Reports"])
def reports_analytics(
    current_user: User = Depends(require_permissions("reports:view")),
    db: Session = Depends(get_db),
):
    total_recordings = db.query(func.count(Recording.id)).scalar() or 0
    total_alerts = db.query(func.count(Alert.id)).scalar() or 0
    false_positives = db.query(func.count(Alert.id)).filter(Alert.status == "FALSE_POSITIVE").scalar() or 0
    resolved_alerts = db.query(func.count(Alert.id)).filter(Alert.status == "RESOLVED").scalar() or 0
    pending_alerts = db.query(func.count(Alert.id)).filter(Alert.status.in_(["NEW", "ACKNOWLEDGED", "UNDER_REVIEW", "ESCALATED"])).scalar() or 0

    # Average acknowledgement time (only computed from actually acknowledged alerts)
    ack_alerts = db.query(Alert).filter(Alert.acknowledged_at.isnot(None)).all()
    avg_ack_sec = None
    if ack_alerts:
        deltas = [(a.acknowledged_at - a.created_at).total_seconds() for a in ack_alerts if a.acknowledged_at >= a.created_at]
        avg_ack_sec = round(sum(deltas) / len(deltas), 1) if deltas else None

    cat_rows = (
        db.query(Detection.category_name, func.count(Detection.id))
        .filter(Detection.category_code != "ROUTINE")
        .group_by(Detection.category_name)
        .all()
    )
    inc_cat_rows = (
        db.query(Incident.category_name, func.count(Incident.id))
        .group_by(Incident.category_name)
        .all()
    )
    lang_rows = (
        db.query(TranscriptSegment.language_label, func.count(TranscriptSegment.id))
        .group_by(TranscriptSegment.language_label)
        .all()
    )
    outcome_rows = (
        db.query(Alert.status, func.count(Alert.id))
        .group_by(Alert.status)
        .all()
    )

    reviewed_total = resolved_alerts + false_positives
    fp_rate = round((false_positives / reviewed_total) * 100, 1) if reviewed_total > 0 else None

    return {
        "data_disclaimer": "All metrics are computed strictly from persisted database records. Model evaluation metrics remain null until a verified labelled benchmark dataset is evaluated.",
        "summary": {
            "total_recordings": total_recordings,
            "total_alerts": total_alerts,
            "pending_alerts": pending_alerts,
            "resolved_alerts": resolved_alerts,
            "false_positives": false_positives,
            "measured_false_positive_rate_pct": fp_rate,
            "avg_acknowledgement_time_sec": avg_ack_sec,
        },
        "category_distribution": [{"category": name, "count": cnt} for name, cnt in cat_rows],
        "incident_category_distribution": [{"category": name, "count": cnt} for name, cnt in inc_cat_rows],
        "language_breakdown": [{"language": name, "segments": cnt} for name, cnt in lang_rows],
        "review_outcomes": [{"status": st, "count": cnt} for st, cnt in outcome_rows],
        "model_evaluation": {
            "benchmark_status": "PENDING_LABELLED_DATASET",
            "precision": None,
            "recall": None,
            "f1_score": None,
            "note": "No fabricated accuracy claims. Upload verified labelled test recordings to measure precision, recall, FP, and FN.",
        },
    }


@api_router.get("/intelligence/patterns", tags=["AI Intelligence"])
def intelligence_cross_visit_patterns(
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    """Cross-visit & cross-call pattern detector (shared visitors + repeat flagged categories)."""
    from app.models.entities import Assignment, Prisoner, Visitor

    # 1. Shared visitors visiting 2+ distinct prisoners (by normalized phone or ID proof)
    assignments = db.query(Assignment).all()
    by_visitor_key: dict[str, dict] = {}
    for a in assignments:
        v = a.visitor
        p = a.prisoner
        if not v or not p:
            continue
        key = (v.phone or "").strip() or (v.id_proof_number or "").strip() or v.visitor_code
        if not key:
            continue
        entry = by_visitor_key.setdefault(
            key,
            {
                "visitor_name": v.full_name,
                "visitor_code": v.visitor_code,
                "identifier": v.phone or v.id_proof_number or v.visitor_code,
                "visit_count": 0,
                "prisoners": {},
            },
        )
        entry["visit_count"] += 1
        entry["prisoners"][p.prisoner_code] = p.full_name

    shared_visitors = [
        {
            "visitor_name": e["visitor_name"],
            "visitor_code": e["visitor_code"],
            "identifier": e["identifier"],
            "visit_count": e["visit_count"],
            "distinct_prisoners": len(e["prisoners"]),
            "prisoners": [f"{code} ({name})" for code, name in sorted(e["prisoners"].items())],
        }
        for e in by_visitor_key.values()
        if len(e["prisoners"]) >= 2 or e["visit_count"] >= 3
    ]
    shared_visitors.sort(key=lambda x: (-x["distinct_prisoners"], -x["visit_count"]))

    # 2. Repeat threat categories & repeated phrases across recordings & live call sessions
    det_rows = (
        db.query(Detection, Recording, LiveSession)
        .outerjoin(Recording, Detection.recording_id == Recording.id)
        .outerjoin(LiveSession, Detection.live_session_id == LiveSession.id)
        .filter(Detection.category_code != "ROUTINE")
        .order_by(Detection.created_at.desc())
        .all()
    )
    prisoner_map = {p.id: p for p in db.query(Prisoner).all()}
    visitor_map = {v.id: v for v in db.query(Visitor).all()}
    repeat_map: dict[tuple[str, str], dict] = {}
    phrase_map: dict[str, dict] = {}

    for det, rec, ls in det_rows:
        pid = (rec.prisoner_id if rec else None) or (ls.prisoner_id if ls else None)
        vid = (rec.visitor_id if rec else None) or (ls.visitor_id if ls else None)
        p = prisoner_map.get(pid) if pid else None
        v = visitor_map.get(vid) if vid else None
        conv_id = rec.id if rec else (ls.id if ls else det.id)
        ref_code = rec.reference_code if rec else (ls.session_code if ls else det.id[:8])
        title = rec.title if rec else ("Live Call Session" if ls else "Detection")
        recorded_at = (rec.recorded_at if rec and rec.recorded_at else det.created_at).isoformat()
        replay_url = f"/recordings?id={rec.id}&t={int(det.start_time_sec or 0)}" if rec else None

        visit_ctx = {
            "source_type": "RECORDING" if rec else "LIVE_CALL",
            "source_id": conv_id,
            "reference_code": ref_code,
            "title": title,
            "prisoner_code": p.prisoner_code if p else None,
            "prisoner_name": p.full_name if p else None,
            "visitor_name": v.full_name if v else None,
            "category_code": det.category_code,
            "priority": det.priority,
            "context_classification": det.context_classification,
            "timestamp_sec": round(float(det.start_time_sec or 0.0), 1),
            "excerpt": det.transcript_excerpt,
            "surrounding_context": det.surrounding_context or "",
            "matched_signals": list(det.matched_signals or []),
            "recorded_at": recorded_at,
            "replay_url": replay_url,
        }

        if pid and p:
            key = (pid, det.category_code)
            entry = repeat_map.setdefault(
                key,
                {
                    "prisoner_id": pid,
                    "prisoner_code": p.prisoner_code,
                    "prisoner_name": p.full_name,
                    "category_code": det.category_code,
                    "category_name": det.category_name,
                    "count": 0,
                    "highest_priority": det.priority,
                    "matching_visits": [],
                },
            )
            entry["count"] += 1
            if det.priority == "CRITICAL":
                entry["highest_priority"] = "CRITICAL"
            elif det.priority == "HIGH" and entry["highest_priority"] not in ("CRITICAL",):
                entry["highest_priority"] = "HIGH"
            if len(entry["matching_visits"]) < 8:
                entry["matching_visits"].append(visit_ctx)

        for sig in (det.matched_signals or []):
            norm_sig = str(sig).strip().lower()
            if not norm_sig:
                continue
            pentry = phrase_map.setdefault(
                norm_sig,
                {
                    "phrase": str(sig).strip(),
                    "occurrence_count": 0,
                    "conversation_ids": set(),
                    "categories": set(),
                    "matching_visits": [],
                },
            )
            pentry["occurrence_count"] += 1
            pentry["conversation_ids"].add(conv_id)
            pentry["categories"].add(det.category_code)
            if len(pentry["matching_visits"]) < 8:
                pentry["matching_visits"].append(visit_ctx)

    repeat_patterns = [e for e in repeat_map.values() if e["count"] >= 2]
    repeat_patterns.sort(key=lambda x: (-x["count"], x["prisoner_code"]))

    repeated_phrase_patterns = [
        {
            "phrase": pe["phrase"],
            "occurrence_count": pe["occurrence_count"],
            "distinct_conversations": len(pe["conversation_ids"]),
            "categories": sorted(pe["categories"]),
            "matching_visits": pe["matching_visits"],
        }
        for pe in phrase_map.values()
        if len(pe["conversation_ids"]) >= 2 or pe["occurrence_count"] >= 2
    ]
    repeated_phrase_patterns.sort(key=lambda x: (-x["distinct_conversations"], -x["occurrence_count"]))

    return {
        "shared_visitors": shared_visitors[:10],
        "repeat_prisoner_patterns": repeat_patterns[:10],
        "repeated_phrase_patterns": repeated_phrase_patterns[:12],
        "interpretation_note": "A repeated phrase or shared visit pattern is a reason to review surrounding context — never standalone proof of wrongdoing.",
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


@api_router.get("/reports/shift-handover", tags=["Reports"])
def shift_handover_report(
    current_user: User = Depends(require_permissions("reports:view")),
    db: Session = Depends(get_db),
):
    """Live executive shift-handover digest (IST day) ready for 1-click PDF print."""
    from datetime import date, time, timedelta
    from zoneinfo import ZoneInfo
    from app.models.entities import Assignment, Constable, DutyShift

    ist = ZoneInfo("Asia/Kolkata")
    now_utc = datetime.now(timezone.utc)
    now_ist = now_utc.astimezone(ist)
    day_start_utc = datetime.combine(now_ist.date(), time.min, tzinfo=ist).astimezone(timezone.utc)
    day_end_utc = (datetime.combine(now_ist.date(), time.min, tzinfo=ist) + timedelta(days=1)).astimezone(timezone.utc)

    today_assignments = (
        db.query(Assignment)
        .filter(Assignment.start_time >= day_start_utc, Assignment.start_time < day_end_utc)
        .order_by(Assignment.start_time.asc())
        .all()
    )
    status_counts: dict[str, int] = {}
    overdue_unack: list[dict] = []
    upcoming_60m: list[dict] = []
    for a in today_assignments:
        status_counts[a.status] = status_counts.get(a.status, 0) + 1
        created_utc = a.created_at if a.created_at.tzinfo else a.created_at.replace(tzinfo=timezone.utc)
        start_utc = a.start_time if a.start_time.tzinfo else a.start_time.replace(tzinfo=timezone.utc)
        if a.status == "ASSIGNED" and (now_utc - created_utc).total_seconds() >= 300:
            overdue_unack.append({
                "id": a.id,
                "assignment_code": a.assignment_code,
                "prisoner_name": a.prisoner.full_name if a.prisoner else "",
                "constable_name": a.constable.full_name if a.constable else "",
                "room_number": a.room.room_number if a.room else "",
                "minutes_waiting": int((now_utc - created_utc).total_seconds() // 60),
            })
        if a.status in ("ASSIGNED", "ACKNOWLEDGED", "ARRIVED_AT_ROOM") and now_utc <= start_utc <= now_utc + timedelta(minutes=60):
            upcoming_60m.append({
                "id": a.id,
                "assignment_code": a.assignment_code,
                "prisoner_name": a.prisoner.full_name if a.prisoner else "",
                "visitor_name": a.visitor.full_name if a.visitor else "",
                "room_number": a.room.room_number if a.room else "",
                "start_time": start_utc.isoformat(),
                "status": a.status,
            })

    on_duty_count = (
        db.query(func.count(func.distinct(DutyShift.constable_id)))
        .filter(
            DutyShift.is_active == True,  # noqa: E712
            DutyShift.start_time <= now_utc,
            DutyShift.end_time >= now_utc,
        )
        .scalar()
        or 0
    )

    total_recs = db.query(func.count(Recording.id)).scalar() or 0
    hashed_recs = (
        db.query(func.count(Recording.id))
        .filter(Recording.integrity_hash_sha256.isnot(None), Recording.integrity_hash_sha256 != "")
        .scalar()
        or 0
    )

    pending_rows = (
        db.query(Alert.priority, func.count(Alert.id))
        .filter(Alert.status == "PENDING_REVIEW")
        .group_by(Alert.priority)
        .all()
    )
    alerts_by_priority = {p: c for p, c in pending_rows}
    open_cases = (
        db.query(func.count(Incident.id))
        .filter(Incident.status.in_(["PENDING_REVIEW", "UNDER_REVIEW", "ESCALATED"]))
        .scalar()
        or 0
    )

    active_calls = []
    for ls in (
        db.query(LiveSession)
        .filter(LiveSession.session_code.like("CALL-%"), LiveSession.status != "STOPPED")
        .all()
    ):
        a_code = ls.session_code.replace("CALL-", "", 1)
        a_obj = db.query(Assignment).filter(Assignment.assignment_code == a_code).first()
        active_calls.append({
            "assignment_id": a_obj.id if a_obj else a_code,
            "assignment_code": a_code,
            "prisoner_name": a_obj.prisoner.full_name if (a_obj and a_obj.prisoner) else "Prisoner",
            "visitor_name": a_obj.visitor.full_name if (a_obj and a_obj.visitor) else "Visitor",
            "room_number": a_obj.room.room_number if (a_obj and a_obj.room) else "-",
            "chunks_received": ls.chunks_received,
            "status": ls.status,
        })

    return {
        "generated_at_ist": now_ist.strftime("%d %b %Y, %I:%M %p IST"),
        "shift_date_ist": now_ist.strftime("%d %b %Y"),
        "generated_by": current_user.full_name,
        "visits_today": {
            "total": len(today_assignments),
            "assigned": status_counts.get("ASSIGNED", 0),
            "acknowledged": status_counts.get("ACKNOWLEDGED", 0),
            "arrived": status_counts.get("ARRIVED_AT_ROOM", 0),
            "completed": status_counts.get("COMPLETED", 0),
            "cancelled": status_counts.get("CANCELLED", 0),
            "overdue_unacknowledged_count": len(overdue_unack),
        },
        "on_duty_constables": on_duty_count,
        "active_live_calls": active_calls,
        "upcoming_visits_60m": upcoming_60m,
        "overdue_unacknowledged": overdue_unack,
        "evidence_integrity": {
            "total_recordings": total_recs,
            "sha256_verified": hashed_recs,
        },
        "alerts_pending": {
            "total": sum(alerts_by_priority.values()),
            "critical": alerts_by_priority.get("CRITICAL", 0),
            "high": alerts_by_priority.get("HIGH", 0),
            "medium": alerts_by_priority.get("MEDIUM", 0),
            "low": alerts_by_priority.get("LOW", 0),
        },
        "open_cases": open_cases,
    }


@api_router.get("/reports/export.csv", tags=["Reports"])
def export_incidents_csv(
    current_user: User = Depends(require_permissions("reports:view")),
    db: Session = Depends(get_db),
):
    incidents = db.query(Incident).order_by(Incident.created_at.desc()).all()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Reference", "Category", "Priority", "Status", "Title", "Excerpt", "Is Demo Data", "Created At"])
    for inc in incidents:
        writer.writerow([
            inc.reference_code,
            inc.category_name,
            inc.priority,
            inc.status,
            inc.title,
            inc.transcript_excerpt,
            "YES" if inc.is_demo_data else "NO",
            inc.created_at.isoformat(),
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=prison360_incidents_report.csv"},
    )


# ==============================================================================
# ADMINISTRATION
# ==============================================================================
@api_router.get("/admin/users", response_model=List[UserSummary], tags=["Administration"])
def admin_list_users(
    current_user: User = Depends(require_permissions("audit:view")),
    db: Session = Depends(get_db),
):
    return [UserSummary.model_validate(u) for u in db.query(User).order_by(User.created_at.asc()).all()]


@api_router.post("/admin/users", response_model=UserSummary, status_code=201, tags=["Administration"])
def admin_create_user(
    payload: UserCreateRequest,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    if db.query(User).filter(User.email == payload.email.lower()).first():
        raise HTTPException(status_code=409, detail="A user with this email already exists.")
    role = db.query(Role).filter(Role.code == payload.role_code.upper()).first()
    if not role:
        raise HTTPException(status_code=400, detail=f"Invalid role code: {payload.role_code}")
    user = User(
        email=payload.email.lower(),
        full_name=payload.full_name,
        badge_number=payload.badge_number,
        facility=payload.facility,
        prison_id=payload.prison_id,
        password_hash=hash_password(payload.password),
        role_id=role.id,
        is_active=True,
    )
    db.add(user)
    record_audit_event(db, action="USER_CREATED", resource_type="USER", resource_id=user.id, actor=current_user, details={"email": user.email, "role": role.code})
    db.commit()
    db.refresh(user)
    return UserSummary.model_validate(user)


@api_router.patch("/admin/users/{user_id}", response_model=UserSummary, tags=["Administration"])
def admin_update_user(
    user_id: str,
    payload: UserUpdateRequest,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")
    if payload.full_name is not None:
        user.full_name = payload.full_name
    if payload.badge_number is not None:
        user.badge_number = payload.badge_number
    if payload.facility is not None:
        user.facility = payload.facility
    if payload.prison_id is not None:
        user.prison_id = payload.prison_id or None
    if payload.is_active is not None:
        user.is_active = payload.is_active
    if payload.role_code is not None:
        role = db.query(Role).filter(Role.code == payload.role_code.upper()).first()
        if not role:
            raise HTTPException(status_code=400, detail="Invalid role code.")
        user.role_id = role.id
    record_audit_event(db, action="USER_UPDATED", resource_type="USER", resource_id=user.id, actor=current_user)
    db.commit()
    db.refresh(user)
    return UserSummary.model_validate(user)


@api_router.get("/admin/roles", response_model=List[RoleSummary], tags=["Administration"])
def admin_list_roles(current_user: User = Depends(require_permissions("audit:view")), db: Session = Depends(get_db)):
    return [RoleSummary.model_validate(r) for r in db.query(Role).order_by(Role.code.asc()).all()]


@api_router.get("/admin/categories", response_model=List[DetectionCategoryOut], tags=["Administration"])
def admin_list_categories(current_user: User = Depends(require_permissions("audit:view")), db: Session = Depends(get_db)):
    return [DetectionCategoryOut.model_validate(c) for c in db.query(DetectionCategory).order_by(DetectionCategory.sort_order.asc()).all()]


@api_router.patch("/admin/categories/{category_id}", response_model=DetectionCategoryOut, tags=["Administration"])
def admin_update_category(
    category_id: str,
    payload: DetectionCategoryUpdate,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    cat = db.query(DetectionCategory).filter(DetectionCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found.")
    if payload.default_priority is not None:
        cat.default_priority = payload.default_priority
    if payload.auto_incident_enabled is not None:
        cat.auto_incident_enabled = payload.auto_incident_enabled
    if payload.is_enabled is not None:
        cat.is_enabled = payload.is_enabled
    if payload.description is not None:
        cat.description = payload.description
    _bump_config_version(db, f"Updated category {cat.code}", current_user)
    record_audit_event(db, action="CATEGORY_UPDATED", resource_type="DETECTION_CATEGORY", resource_id=cat.id, actor=current_user, details={"code": cat.code})
    db.commit()
    db.refresh(cat)
    return DetectionCategoryOut.model_validate(cat)


@api_router.get("/admin/rules", response_model=List[DetectionRuleOut], tags=["Administration"])
def admin_list_rules(
    category: Optional[str] = None,
    approval_status: Optional[str] = None,
    current_user: User = Depends(require_permissions("audit:view")),
    db: Session = Depends(get_db),
):
    q = db.query(DetectionRule)
    if category:
        q = q.filter(DetectionRule.category_code == category)
    if approval_status:
        q = q.filter(DetectionRule.approval_status == approval_status.upper())
    return [DetectionRuleOut.model_validate(r) for r in q.order_by(DetectionRule.approval_status.desc(), DetectionRule.category_code.asc(), DetectionRule.phrase.asc()).all()]


@api_router.post("/admin/rules/propose", response_model=DetectionRuleOut, status_code=201, tags=["Administration"])
def officer_propose_rule(
    payload: DetectionRulePropose,
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    """Allow an officer to propose a code-word phrase or mark a false alarm without auto-activating or globally suppressing words."""
    cat = db.query(DetectionCategory).filter(DetectionCategory.code == payload.category_code).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Detection category not found.")
    rule_type = payload.rule_type if payload.rule_type in ("INDICATOR_PHRASE", "FALSE_ALARM_NOTE") else "INDICATOR_PHRASE"
    latest_ver = db.query(DetectionConfigVersion).order_by(DetectionConfigVersion.version_number.desc()).first()
    ver = latest_ver.version_number if latest_ver else 1

    rule = DetectionRule(
        category_code=payload.category_code,
        language_code=payload.language_code,
        phrase=payload.phrase.strip(),
        rule_type=rule_type,
        weight=payload.weight,
        requires_context=True,
        is_enabled=False,
        approval_status="PROPOSED",
        proposed_by_id=current_user.id,
        proposal_note=payload.proposal_note.strip(),
        version=ver,
    )
    db.add(rule)
    record_audit_event(
        db,
        action="RULE_PROPOSED",
        resource_type="DETECTION_RULE",
        actor=current_user,
        details={"phrase": rule.phrase, "rule_type": rule_type, "category": payload.category_code},
    )
    db.commit()
    db.refresh(rule)
    return DetectionRuleOut.model_validate(rule)


@api_router.post("/admin/rules/{rule_id}/review", response_model=DetectionRuleOut, tags=["Administration"])
def review_rule_proposal(
    rule_id: str,
    payload: DetectionRuleReview,
    current_user: User = Depends(require_permissions("alerts:manage")),
    db: Session = Depends(get_db),
):
    """Approve or reject a proposed dictionary phrase or false-alarm feedback (authorized reviewer only)."""
    perms = set(current_user.role.permissions or [])
    if "*" not in perms and current_user.role.code not in ("SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "SUPERVISOR"):
        raise HTTPException(status_code=403, detail="Only an authorised supervisor or administrator may approve dictionary rule changes.")

    rule = db.query(DetectionRule).filter(DetectionRule.id == rule_id).first()
    if not rule:
        raise HTTPException(status_code=404, detail="Rule not found.")
    decision = payload.decision.upper()
    if decision not in ("APPROVED", "REJECTED"):
        raise HTTPException(status_code=400, detail="Decision must be APPROVED or REJECTED.")

    ver = _bump_config_version(db, f"{decision} rule proposal '{rule.phrase}'", current_user)
    rule.approval_status = decision
    rule.reviewed_by_id = current_user.id
    if payload.weight is not None:
        rule.weight = payload.weight
    if payload.review_note.strip():
        rule.proposal_note = f"{rule.proposal_note} | Reviewer: {payload.review_note.strip()}".strip(" |")
    # False-alarm notes never auto-suppress words globally; approved indicator phrases become active
    rule.is_enabled = (decision == "APPROVED" and rule.rule_type != "FALSE_ALARM_NOTE")
    rule.version = ver
    record_audit_event(
        db,
        action=f"RULE_PROPOSAL_{decision}",
        resource_type="DETECTION_RULE",
        resource_id=rule.id,
        actor=current_user,
        details={"phrase": rule.phrase, "rule_type": rule.rule_type, "version": ver, "is_enabled": rule.is_enabled},
    )
    db.commit()
    db.refresh(rule)
    return DetectionRuleOut.model_validate(rule)


@api_router.post("/admin/rules", response_model=DetectionRuleOut, status_code=201, tags=["Administration"])
def admin_create_rule(
    payload: DetectionRuleCreate,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    ver = _bump_config_version(db, f"Added rule '{payload.phrase}' to {payload.category_code}", current_user)
    rule = DetectionRule(
        category_code=payload.category_code,
        language_code=payload.language_code,
        phrase=payload.phrase.strip(),
        rule_type=payload.rule_type,
        weight=payload.weight,
        requires_context=payload.requires_context,
        is_enabled=payload.is_enabled,
        version=ver,
    )
    db.add(rule)
    record_audit_event(db, action="RULE_CREATED", resource_type="DETECTION_RULE", actor=current_user, details={"phrase": payload.phrase, "version": ver})
    db.commit()
    db.refresh(rule)
    return DetectionRuleOut.model_validate(rule)


@api_router.patch("/admin/rules/{rule_id}", response_model=DetectionRuleOut, tags=["Administration"])
def admin_update_rule(
    rule_id: str,
    payload: DetectionRuleUpdate,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    rule = db.query(DetectionRule).filter(DetectionRule.id == rule_id).first()
    if not rule:
        raise HTTPException(status_code=404, detail="Rule not found.")
    ver = _bump_config_version(db, f"Updated rule '{rule.phrase}'", current_user)
    if payload.phrase is not None:
        rule.phrase = payload.phrase.strip()
    if payload.language_code is not None:
        rule.language_code = payload.language_code
    if payload.rule_type is not None:
        rule.rule_type = payload.rule_type
    if payload.weight is not None:
        rule.weight = payload.weight
    if payload.requires_context is not None:
        rule.requires_context = payload.requires_context
    if payload.is_enabled is not None:
        rule.is_enabled = payload.is_enabled
    rule.version = ver
    record_audit_event(db, action="RULE_UPDATED", resource_type="DETECTION_RULE", resource_id=rule.id, actor=current_user, details={"version": ver, "is_enabled": rule.is_enabled})
    db.commit()
    db.refresh(rule)
    return DetectionRuleOut.model_validate(rule)


@api_router.delete("/admin/rules/{rule_id}", status_code=204, tags=["Administration"])
def admin_delete_rule(
    rule_id: str,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    rule = db.query(DetectionRule).filter(DetectionRule.id == rule_id).first()
    if not rule:
        raise HTTPException(status_code=404, detail="Rule not found.")
    ver = _bump_config_version(db, f"Deleted rule '{rule.phrase}'", current_user)
    db.delete(rule)
    record_audit_event(db, action="RULE_DELETED", resource_type="DETECTION_RULE", resource_id=rule_id, actor=current_user, details={"version": ver})
    db.commit()
    return None


@api_router.get("/admin/config-versions", tags=["Administration"])
def admin_list_config_versions(current_user: User = Depends(require_permissions("audit:view")), db: Session = Depends(get_db)):
    rows = db.query(DetectionConfigVersion).order_by(DetectionConfigVersion.version_number.desc()).limit(20).all()
    return [{"version_number": r.version_number, "summary": r.summary, "created_at": r.created_at.isoformat()} for r in rows]


@api_router.get("/admin/sources", response_model=List[AudioSourceOut], tags=["Administration"])
def list_audio_sources(current_user: User = Depends(require_permissions("audit:view")), db: Session = Depends(get_db)):
    return [AudioSourceOut.model_validate(s) for s in db.query(AudioSource).order_by(AudioSource.code.asc()).all()]


@api_router.post("/admin/sources", response_model=AudioSourceOut, status_code=201, tags=["Administration"])
def create_audio_source(
    payload: AudioSourceCreate,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    if db.query(AudioSource).filter(AudioSource.code == payload.code).first():
        raise HTTPException(status_code=409, detail="Audio source code already exists.")
    src = AudioSource(**payload.model_dump(), health_status="READY")
    db.add(src)
    record_audit_event(db, action="AUDIO_SOURCE_ADDED", resource_type="AUDIO_SOURCE", actor=current_user, details={"code": payload.code})
    db.commit()
    db.refresh(src)
    return AudioSourceOut.model_validate(src)


@api_router.delete("/admin/sources/{source_id}", status_code=204, tags=["Administration"])
def delete_audio_source(
    source_id: str,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    src = db.query(AudioSource).filter(AudioSource.id == source_id).first()
    if not src:
        raise HTTPException(status_code=404, detail="Audio source not found.")
    code = src.code
    db.delete(src)
    record_audit_event(db, action="AUDIO_SOURCE_DELETED", resource_type="AUDIO_SOURCE", resource_id=source_id, actor=current_user, details={"code": code})
    db.commit()
    return None


@api_router.get("/admin/audit-logs", response_model=List[AuditLogOut], tags=["Administration"])
def list_audit_logs(
    limit: int = Query(default=100, le=500),
    action: Optional[str] = None,
    current_user: User = Depends(require_permissions("audit:view")),
    db: Session = Depends(get_db),
):
    q = db.query(AuditLog)
    if action:
        q = q.filter(AuditLog.action.ilike(f"%{action}%"))
    return [AuditLogOut.model_validate(l) for l in q.order_by(AuditLog.created_at.desc()).limit(limit).all()]


@api_router.get("/admin/settings", response_model=List[SystemSettingOut], tags=["Administration"])
def list_settings(current_user: User = Depends(require_permissions("audit:view")), db: Session = Depends(get_db)):
    return [SystemSettingOut.model_validate(s) for s in db.query(SystemSetting).order_by(SystemSetting.key.asc()).all()]


@api_router.patch("/admin/settings/{key}", response_model=SystemSettingOut, tags=["Administration"])
def update_setting(
    key: str,
    payload: SystemSettingUpdate,
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    setting = db.query(SystemSetting).filter(SystemSetting.key == key).first()
    if not setting:
        raise HTTPException(status_code=404, detail="Setting not found.")
    setting.value = payload.value
    record_audit_event(db, action="SETTING_UPDATED", resource_type="SETTING", resource_id=key, actor=current_user)
    db.commit()
    db.refresh(setting)
    return SystemSettingOut.model_validate(setting)


# Safe allowlisted Super Admin database explorer (no raw SQL execution, sensitive fields redacted)
_DB_EXPLORER_MODELS = [
    ("prisoners", "Prisoners", Prisoner),
    ("prison_cells", "Prison Cells", PrisonCell),
    ("cell_movements", "Cell Movements", CellMovement),
    ("visitors", "Visitors", Visitor),
    ("constables", "Constables", Constable),
    ("rooms", "Meeting Rooms", Room),
    ("assignments", "Visit Assignments", Assignment),
    ("approved_contacts", "Approved Contacts", ApprovedContact),
    ("recordings", "Audio Recordings", Recording),
    ("live_sessions", "Live Call Sessions", LiveSession),
    ("alerts", "AI Alerts", Alert),
    ("incidents", "Case Incidents", Incident),
    ("prisons", "Prisons", Prison),
    ("audit_logs", "Audit Logs", AuditLog),
    ("users", "Officer Accounts", User),
]
_REDACTED_DB_FIELDS = {"password_hash", "gate_pass_token", "storage_key"}


@api_router.get("/admin/db-tables", tags=["Administration"])
def inspect_database_tables(
    table: str = Query(default="prisoners"),
    search: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    current_user: User = Depends(require_permissions("*")),
    db: Session = Depends(get_db),
):
    """Super Admin read-only structured PostgreSQL table viewer with redacted secrets."""
    model_map = {name: (label, model) for name, label, model in _DB_EXPLORER_MODELS}
    target_name = (table or "prisoners").strip().lower()
    if target_name not in model_map:
        raise HTTPException(status_code=400, detail=f"Table '{table}' is not available in the database viewer.")

    summaries = []
    for t_name, t_label, model in _DB_EXPLORER_MODELS:
        cols = [
            {
                "name": col.name,
                "type": str(col.type),
                "nullable": bool(col.nullable),
                "primary_key": bool(col.primary_key),
            }
            for col in model.__table__.columns
            if col.name not in _REDACTED_DB_FIELDS
        ]
        count = db.query(func.count(model.id)).scalar() or 0
        summaries.append(
            {
                "name": t_name,
                "label": t_label,
                "row_count": int(count),
                "columns": cols,
            }
        )

    sel_label, sel_model = model_map[target_name]
    visible_cols = [c for c in sel_model.__table__.columns if c.name not in _REDACTED_DB_FIELDS]

    search_term = (search or "").strip()
    rows_out = []
    if search_term:
        q = db.query(sel_model)
        like = f"%{search_term}%"
        str_clauses = [
            col.ilike(like)
            for col in visible_cols
            if "VARCHAR" in str(col.type).upper() or "TEXT" in str(col.type).upper()
        ]
        if str_clauses:
            q = q.filter(or_(*str_clauses))

        if hasattr(sel_model, "updated_at"):
            q = q.order_by(sel_model.updated_at.desc())
        elif hasattr(sel_model, "moved_at"):
            q = q.order_by(sel_model.moved_at.desc())
        elif hasattr(sel_model, "created_at"):
            q = q.order_by(sel_model.created_at.desc())

        for obj in q.limit(limit).all():
            row_dict = {}
            for col in visible_cols:
                val = getattr(obj, col.name, None)
                if isinstance(val, datetime):
                    row_dict[col.name] = val.isoformat()
                elif isinstance(val, (dict, list)):
                    row_dict[col.name] = val
                else:
                    row_dict[col.name] = val
            rows_out.append(row_dict)

    selected_summary = next((s for s in summaries if s["name"] == target_name), None)
    return {
        "dialect": db.bind.dialect.name if db.bind else engine.dialect.name,
        "database": engine.url.database or "prisoner",
        "tables": summaries,
        "selected": {
            "name": target_name,
            "label": sel_label,
            "row_count": selected_summary["row_count"] if selected_summary else len(rows_out),
            "columns": selected_summary["columns"] if selected_summary else [],
            "rows": rows_out,
        },
    }

