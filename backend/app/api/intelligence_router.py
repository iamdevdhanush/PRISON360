"""Module 3: Reusable AI-Based Conversation Intelligence API.

Provides modular, model-agnostic endpoints for:
- Batch transcript analysis (e.g. Module 1 Recorded Audio)
- Incremental live segment analysis (e.g. Module 2 Live Calls)
- Standardized JSON results across both modules
- Officer human review actions: CONFIRM, DISMISS, or CORRECT flagged results
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user, require_permissions
from app.models.entities import Alert, Detection, TranscriptSegment, User
from app.services.audit import record_audit_event
from app.services.contextual_classifier import get_contextual_classifier
from app.services.language_id import identify_segment_language

intelligence_router = APIRouter(tags=["Module 3 · Conversation Intelligence"])

CATEGORY_LABEL_MAP: Dict[str, str] = {
    "THREAT": "Threatening language",
    "ABUSE": "Abusive language",
    "INTIMIDATION": "Intimidation",
    "VIOLENCE": "Possible violence-related communication",
    "ESCAPE": "Security-sensitive communication",
    "PROHIBITED_ACTIVITY": "Security-sensitive communication",
    "EXTORTION": "Security-sensitive communication",
    "BRIBERY": "Security-sensitive communication",
    "COORDINATED_ACTIVITY": "Security-sensitive communication",
    "EMERGENCY_DISTRESS": "Security-sensitive communication",
    "ROUTINE": "Normal conversation",
}

PRIORITY_LABEL_MAP: Dict[str, str] = {
    "CRITICAL": "Critical",
    "HIGH": "High",
    "MEDIUM": "Medium",
    "LOW": "Low",
    "INFO": "Low",
}

REVERSE_CATEGORY_MAP: Dict[str, str] = {
    "threatening language": "THREAT",
    "abusive language": "ABUSE",
    "intimidation": "INTIMIDATION",
    "possible violence-related communication": "VIOLENCE",
    "security-sensitive communication": "PROHIBITED_ACTIVITY",
    "normal conversation": "ROUTINE",
}


class SegmentInput(BaseModel):
    segment_id: Optional[str] = None
    original_text: str = Field(..., min_length=1, max_length=5000)
    translated_text: Optional[str] = Field(default=None, max_length=5000)
    language: Optional[str] = Field(default="auto")
    start_timestamp: float = Field(default=0.0, ge=0.0)
    end_timestamp: float = Field(default=0.0, ge=0.0)
    speaker_label: Optional[str] = None


class BatchAnalyzeRequest(BaseModel):
    conversation_id: str = Field(..., min_length=1, max_length=120)
    segments: List[SegmentInput] = Field(..., min_length=1, max_length=500)


class IncrementalAnalyzeRequest(BaseModel):
    conversation_id: str = Field(..., min_length=1, max_length=120)
    segment: SegmentInput
    previous_segments: List[str] = Field(default_factory=list, max_length=10)


class IntelligenceResultOut(BaseModel):
    conversation_id: str
    segment_id: str
    original_text: str
    translated_text: Optional[str] = None
    language: str
    start_timestamp: float
    end_timestamp: float
    category: str
    category_code: str
    review_priority: str
    confidence: Optional[float] = None
    explanation: str
    review_status: str
    context_classification: str
    surrounding_context: str = ""
    model_name: str
    evidence_strength: str


class DetectionReviewRequest(BaseModel):
    action: str = Field(..., description="CONFIRM | DISMISS | CORRECT")
    corrected_category: Optional[str] = None
    corrected_priority: Optional[str] = None
    officer_remarks: str = Field(default="", max_length=1000)


def _map_category_label(category_code: str) -> str:
    return CATEGORY_LABEL_MAP.get((category_code or "").upper(), "Security-sensitive communication")


def _map_priority_label(priority: str) -> str:
    return PRIORITY_LABEL_MAP.get((priority or "").upper(), "Low")


def _analyze_one(
    conversation_id: str,
    seg: SegmentInput,
    neighbor_context: str,
    db: Session,
) -> IntelligenceResultOut:
    seg_id = seg.segment_id or str(uuid.uuid4())
    clean_text = seg.original_text.strip()
    norm_lang = (seg.language or "auto").split("-")[0].lower()

    if norm_lang in ("auto", "und", ""):
        lid = identify_segment_language(clean_text)
        resolved_lang = lid.code
    else:
        resolved_lang = norm_lang

    try:
        classifier = get_contextual_classifier()
        if classifier is None:
            raise RuntimeError("No contextual classifier configured.")
        out = classifier.classify_segment(
            text=clean_text,
            language_code=resolved_lang,
            db=db,
            neighbor_context=neighbor_context,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"AI conversation intelligence model is unavailable: {exc}",
        ) from exc

    review_status = "PENDING_REVIEW" if out.should_alert else "AUTO_ROUTINE"
    return IntelligenceResultOut(
        conversation_id=conversation_id,
        segment_id=seg_id,
        original_text=clean_text,
        translated_text=seg.translated_text,
        language=resolved_lang,
        start_timestamp=round(float(seg.start_timestamp), 2),
        end_timestamp=round(float(max(seg.end_timestamp, seg.start_timestamp)), 2),
        category=_map_category_label(out.category_code),
        category_code=out.category_code,
        review_priority=_map_priority_label(out.priority),
        confidence=out.confidence,
        explanation=out.explanation,
        review_status=review_status,
        context_classification=out.context_classification,
        surrounding_context=(neighbor_context or "").strip(),
        model_name=out.model_name,
        evidence_strength=out.evidence_strength,
    )


@intelligence_router.post("/intelligence/analyze-batch", response_model=List[IntelligenceResultOut])
def analyze_batch_segments(
    payload: BatchAnalyzeRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Batch contextual analysis for recorded audio transcripts (preserves surrounding turn context)."""
    results: List[IntelligenceResultOut] = []
    n = len(payload.segments)
    for i, seg in enumerate(payload.segments):
        prev_txt = payload.segments[i - 1].original_text.strip() if i > 0 else ""
        results.append(_analyze_one(payload.conversation_id, seg, prev_txt, db))
    return results


@intelligence_router.post("/intelligence/analyze-segment", response_model=IntelligenceResultOut)
def analyze_single_segment_live(
    payload: IncrementalAnalyzeRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Incremental live contextual analysis for a single transcript segment with recent conversation context."""
    neighbor = " | ".join(s.strip() for s in payload.previous_segments[-3:] if s and s.strip())
    return _analyze_one(payload.conversation_id, payload.segment, neighbor, db)


@intelligence_router.get("/intelligence/results", response_model=List[IntelligenceResultOut])
def list_standardized_results(
    conversation_id: Optional[str] = Query(default=None, description="recording_id or live_session_id"),
    review_status: Optional[str] = Query(default=None),
    include_normal: bool = False,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return persisted detections in the standardized Module 3 JSON format."""
    q = db.query(Detection)
    if conversation_id:
        q = q.filter(
            (Detection.recording_id == conversation_id) | (Detection.live_session_id == conversation_id)
        )
    if review_status:
        q = q.filter(Detection.review_status == review_status.upper())
    if not include_normal:
        q = q.filter(Detection.category_code != "ROUTINE")

    dets = q.order_by(Detection.created_at.desc()).limit(200).all()
    seg_ids = [d.segment_id for d in dets if d.segment_id]
    segs_by_id = {
        s.id: s for s in db.query(TranscriptSegment).filter(TranscriptSegment.id.in_(seg_ids)).all()
    } if seg_ids else {}

    out: List[IntelligenceResultOut] = []
    for d in dets:
        seg = segs_by_id.get(d.segment_id) if d.segment_id else None
        out.append(
            IntelligenceResultOut(
                conversation_id=d.recording_id or d.live_session_id or "standalone",
                segment_id=d.segment_id or d.id,
                original_text=seg.text if seg else d.transcript_excerpt,
                translated_text=(seg.translated_text if seg else None) or d.english_translation,
                language=d.language_code,
                start_timestamp=round(float(d.start_time_sec or 0.0), 2),
                end_timestamp=round(float(d.end_time_sec or 0.0), 2),
                category=_map_category_label(d.category_code),
                category_code=d.category_code,
                review_priority=_map_priority_label(d.priority),
                confidence=d.confidence,
                explanation=d.explanation,
                review_status=d.review_status,
                context_classification=d.context_classification,
                surrounding_context=d.surrounding_context or "",
                model_name=d.model_name,
                evidence_strength=d.evidence_strength,
            )
        )
    return out


@intelligence_router.post("/detections/{detection_id}/review")
def review_detection(
    detection_id: str,
    payload: DetectionReviewRequest,
    request: Request,
    current_user: User = Depends(require_permissions("alerts:manage")),
    db: Session = Depends(get_db),
):
    """Officer human review: CONFIRM, DISMISS, or CORRECT a flagged detection."""
    det = db.query(Detection).filter(Detection.id == detection_id).first()
    if not det:
        raise HTTPException(status_code=404, detail="Detection not found.")

    action = payload.action.strip().upper()
    if action not in ("CONFIRM", "DISMISS", "CORRECT"):
        raise HTTPException(status_code=400, detail="Action must be CONFIRM, DISMISS, or CORRECT.")

    old_snapshot = {
        "review_status": det.review_status,
        "category_code": det.category_code,
        "priority": det.priority,
    }

    if action == "CONFIRM":
        det.review_status = "CONFIRMED"
        linked_alert_status = "ACKNOWLEDGED"
    elif action == "DISMISS":
        det.review_status = "DISMISSED"
        linked_alert_status = "FALSE_POSITIVE"
    else:
        if not payload.corrected_category and not payload.corrected_priority:
            raise HTTPException(
                status_code=400,
                detail="Provide corrected_category or corrected_priority when action is CORRECT.",
            )
        det.review_status = "CORRECTED"
        if payload.corrected_category:
            mapped_code = REVERSE_CATEGORY_MAP.get(
                payload.corrected_category.strip().lower(),
                payload.corrected_category.strip().upper(),
            )
            det.category_code = mapped_code
            det.category_name = _map_category_label(mapped_code)
        if payload.corrected_priority:
            det.priority = payload.corrected_priority.strip().upper()
        linked_alert_status = "UNDER_REVIEW"

    # Sync linked alert if present
    alert = db.query(Alert).filter(Alert.detection_id == det.id).first()
    if alert:
        now_iso = datetime.now(timezone.utc).isoformat()
        alert.status = linked_alert_status
        if payload.officer_remarks:
            alert.officer_remarks = payload.officer_remarks.strip()
        hist = list(alert.history or [])
        hist.append({
            "timestamp": now_iso,
            "actor": current_user.full_name,
            "action": f"DETECTION_{action}",
            "note": payload.officer_remarks.strip() or f"Officer marked detection as {det.review_status}.",
        })
        alert.history = hist

    record_audit_event(
        db,
        action=f"DETECTION_{action}",
        resource_type="DETECTION",
        resource_id=det.id,
        actor=current_user,
        details={
            "old": old_snapshot,
            "new": {
                "review_status": det.review_status,
                "category_code": det.category_code,
                "priority": det.priority,
            },
            "remarks": payload.officer_remarks.strip(),
        },
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(det)

    return {
        "id": det.id,
        "conversation_id": det.recording_id or det.live_session_id or "standalone",
        "segment_id": det.segment_id or det.id,
        "category": _map_category_label(det.category_code),
        "category_code": det.category_code,
        "review_priority": _map_priority_label(det.priority),
        "review_status": det.review_status,
        "confidence": det.confidence,
        "explanation": det.explanation,
    }


@intelligence_router.post("/intelligence/investigate")
def investigate_conversation(
    payload: BatchAnalyzeRequest,
    current_user: User = Depends(require_permissions("alerts:view")),
):
    """Run Sarvam 105B full-context multi-turn investigation on any transcript batch (recorded or live)."""
    from app.services.sarvam_investigator import investigate_segments

    seg_dicts = [
        {
            "segment_index": idx,
            "start_time_sec": s.start_timestamp,
            "speaker_label": s.speaker_label or "Speaker",
            "text": s.original_text,
        }
        for idx, s in enumerate(payload.segments)
    ]
    report = investigate_segments(seg_dicts, context_label=f"Conversation {payload.conversation_id}")
    return report.model_dump(mode="json")
