"""Independent FastAPI router for the Code-Word Intelligence module.

All routes live under `/api/v1/codewords/*`.
STRICT NON-INTERFERENCE:
- Never inserts into `recordings`, `transcript_segments`, `detections`, `alerts`, or `incidents`.
- Never invokes `analyze_and_persist_segment()` or modifies existing suspicious-detection rules.
- Reuses `validate_audio_bytes()`, `get_asr_adapter()`, JWT/RBAC, and `record_audit_event()` safely.
"""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import require_permissions
from app.core.storage import ALLOWED_AUDIO_EXTENSIONS, sanitize_filename
from app.models.codewords import CodeWordAnalysis, CodeWordEntry, CodeWordReview
from app.models.entities import User
from app.schemas.codewords import (
    ALLOWED_LANGUAGES,
    CodeWordAnalysisOut,
    CodeWordEntryCreate,
    CodeWordEntryOut,
    CodeWordEntryUpdate,
    CodeWordMatchOut,
    CodeWordOverviewOut,
    CodeWordReviewOut,
    CodeWordReviewRequest,
    CodeWordTextAnalyzeRequest,
)
from app.services.asr_adapter import get_asr_adapter
from app.services.audio_utils import validate_audio_bytes
from app.services.audit import record_audit_event
from app.services.codeword_service import (
    UNCERTAINTY_NOTICE,
    normalize_expression,
    run_codeword_analysis,
)
from app.services.gemini_codeword_adapter import get_gemini_codeword_adapter

codeword_router = APIRouter(prefix="/codewords", tags=["Code-Word Intelligence"])

_DECISION_STATUS_MAP = {
    "CONFIRM": "Human Confirmed",
    "DISMISS": "Dismissed",
    "NEEDS_MORE_CONTEXT": "Needs More Context",
}


def _serialize_analysis(
    record: CodeWordAnalysis,
    asr_engine: Optional[str] = None,
    asr_status: Optional[str] = None,
    asr_note: Optional[str] = None,
) -> CodeWordAnalysisOut:
    lex = record.lexicon_results or {}
    gem = record.gemini_results or {}
    reviews = list(record.reviews or [])
    latest = reviews[0] if reviews else None
    review_status = _DECISION_STATUS_MAP.get(latest.decision, "Pending Review") if latest else "Pending Review"
    matches_raw = lex.get("matches") or []
    matches = [CodeWordMatchOut.model_validate(m) for m in matches_raw]
    overall = review_status if latest and latest.decision in ("CONFIRM", "DISMISS") else record.overall_status
    return CodeWordAnalysisOut(
        id=record.id,
        analysis_source=record.analysis_source,
        transcript_text=record.transcript_text,
        language=record.language,
        language_label=lex.get("language_label") or record.language,
        overall_status=overall,
        lexicon_match_status=lex.get("status") or ("MATCHED" if matches else "NO_MATCH"),
        gemini_status=gem.get("status") or "DISABLED",
        gemini_summary=gem.get("summary_note") or gem.get("note") or None,
        asr_engine=asr_engine or lex.get("asr_engine"),
        asr_status=asr_status or lex.get("asr_status"),
        asr_note=asr_note or lex.get("asr_note"),
        matches=matches,
        uncertainty_notice=lex.get("uncertainty_notice") or UNCERTAINTY_NOTICE,
        review_status=review_status,
        latest_review=CodeWordReviewOut.model_validate(latest) if latest else None,
        reviews=[CodeWordReviewOut.model_validate(r) for r in reviews],
        created_at=record.created_at,
        created_by=record.created_by,
    )


# ------------------------------------------------------------------------------
# Overview & Status
# ------------------------------------------------------------------------------
@codeword_router.get("/overview", response_model=CodeWordOverviewOut)
def codeword_overview(
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    analyses = db.query(CodeWordAnalysis).all()
    total = len(analyses)
    potential = 0
    pending = 0
    confirmed = 0
    dismissed = 0

    for a in analyses:
        lex_matches = (a.lexicon_results or {}).get("matches") or []
        if lex_matches:
            potential += 1
        latest = a.reviews[0] if a.reviews else None
        if latest is None:
            if lex_matches:
                pending += 1
        elif latest.decision == "CONFIRM":
            confirmed += 1
        elif latest.decision == "DISMISS":
            dismissed += 1
        else:
            pending += 1

    active_entries = db.query(CodeWordEntry).filter(CodeWordEntry.is_active.is_(True)).count()
    gem_info = get_gemini_codeword_adapter().status_info()
    asr_info = get_asr_adapter().status_info()

    notice_parts = []
    if asr_info.get("is_cloud_api"):
        notice_parts.append(f"Audio uploads use {asr_info.get('provider')} cloud STT.")
    if gem_info.get("active"):
        notice_parts.append(f"Matched excerpts are sent to Google Gemini ({gem_info['model']}) for context review.")
    else:
        notice_parts.append("External Gemini processing is disabled; local lexicon & contextual checks only.")

    return CodeWordOverviewOut(
        total_analyses=total,
        potential_expression_matches=potential,
        pending_officer_reviews=pending,
        confirmed_dictionary_matches=confirmed,
        active_lexicon_entries=active_entries,
        dismissed_analyses=dismissed,
        gemini_enabled=bool(gem_info["enabled"]),
        gemini_configured=bool(gem_info["configured"]),
        gemini_model=str(gem_info["model"]),
        asr_provider=str(asr_info.get("provider") or "unavailable"),
        external_transmission_notice=" ".join(notice_parts),
    )


# ------------------------------------------------------------------------------
# Text Analysis
# ------------------------------------------------------------------------------
@codeword_router.post("/analyze-text", response_model=CodeWordAnalysisOut, status_code=201)
def analyze_text_codewords(
    payload: CodeWordTextAnalyzeRequest,
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    """Run the independent Code-Word Intelligence pipeline on a text transcript."""
    record = run_codeword_analysis(
        db=db,
        transcript_text=payload.transcript_text,
        requested_language=payload.language,
        context_window=payload.context_window,
        analysis_source="TEXT",
        created_by=current_user.id,
        persist=True,
    )
    return _serialize_analysis(record)


# ------------------------------------------------------------------------------
# Audio Analysis (read-only reuse of validation + Sarvam ASR; zero side effects)
# ------------------------------------------------------------------------------
@codeword_router.post("/analyze-audio", response_model=CodeWordAnalysisOut, status_code=201)
async def analyze_audio_codewords(
    file: UploadFile = File(...),
    language: str = Form("auto"),
    context_window: Optional[str] = Form(None),
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    """Validate audio, transcribe via existing ASR adapter, and run isolated code-word analysis."""
    settings = get_settings()
    lang_norm = (language or "auto").strip().lower()
    if lang_norm not in ALLOWED_LANGUAGES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported language code '{language}'. Allowed: {', '.join(sorted(ALLOWED_LANGUAGES))}",
        )

    filename = sanitize_filename(file.filename or "audio_upload.wav")
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported audio format '{ext}'. Allowed: {', '.join(sorted(ALLOWED_AUDIO_EXTENSIONS))}",
        )

    max_bytes = settings.max_upload_size_mb * 1024 * 1024
    chunks: List[bytes] = []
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
    is_valid, val_err, _dur, _sr, _ch, _peaks = validate_audio_bytes(data, filename)
    if not is_valid:
        raise HTTPException(status_code=400, detail=val_err)

    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=ext)
    tmp_path = Path(tmp.name)
    try:
        tmp.write(data)
        tmp.close()
        lang_arg = None if lang_norm in ("auto", "und") else lang_norm.split("-")[0]
        asr_result = await run_in_threadpool(get_asr_adapter().transcribe_file, tmp_path, lang_arg)
    finally:
        tmp_path.unlink(missing_ok=True)

    transcript_text = " ".join((seg.text or "").strip() for seg in (asr_result.segments or []) if (seg.text or "").strip())
    if not transcript_text:
        raise HTTPException(
            status_code=503 if asr_result.status in ("FAILED", "TRANSCRIPTION_PENDING") else 422,
            detail=asr_result.note or "Speech-to-text returned an empty transcript.",
        )

    record = run_codeword_analysis(
        db=db,
        transcript_text=transcript_text,
        requested_language=lang_norm,
        context_window=context_window,
        analysis_source="AUDIO",
        created_by=current_user.id,
        persist=False,
    )
    # Attach non-sensitive ASR metadata without creating any Recording/Detection/Alert rows
    lex = dict(record.lexicon_results or {})
    lex["asr_engine"] = asr_result.engine
    lex["asr_status"] = asr_result.status
    lex["asr_note"] = asr_result.note
    record.lexicon_results = lex
    db.add(record)
    db.commit()
    db.refresh(record)

    return _serialize_analysis(record, asr_engine=asr_result.engine, asr_status=asr_result.status, asr_note=asr_result.note)


# ------------------------------------------------------------------------------
# Lexicon Dictionary CRUD
# ------------------------------------------------------------------------------
@codeword_router.get("/lexicon", response_model=List[CodeWordEntryOut])
def list_lexicon_entries(
    search: Optional[str] = Query(default=None),
    language: Optional[str] = Query(default=None),
    active_only: bool = Query(default=False),
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    q = db.query(CodeWordEntry)
    if active_only:
        q = q.filter(CodeWordEntry.is_active.is_(True))
    if language and language.lower() != "all":
        q = q.filter(CodeWordEntry.language == language.lower())
    if search and search.strip():
        pat = f"%{search.strip()}%"
        q = q.filter(
            or_(
                CodeWordEntry.expression.ilike(pat),
                CodeWordEntry.normalized_expression.ilike(pat),
                CodeWordEntry.contextual_definition.ilike(pat),
                CodeWordEntry.category.ilike(pat),
            )
        )
    entries = q.order_by(CodeWordEntry.updated_at.desc()).limit(250).all()
    return [CodeWordEntryOut.model_validate(e) for e in entries]


@codeword_router.post("/lexicon", response_model=CodeWordEntryOut, status_code=201)
def create_lexicon_entry(
    payload: CodeWordEntryCreate,
    request: Request,
    current_user: User = Depends(require_permissions("alerts:manage")),
    db: Session = Depends(get_db),
):
    norm_expr = normalize_expression(payload.expression)
    if not norm_expr:
        raise HTTPException(status_code=400, detail="Expression must contain searchable characters.")
    clean_alts = [a.strip() for a in payload.alternative_spellings if isinstance(a, str) and a.strip()]
    entry = CodeWordEntry(
        expression=payload.expression,
        normalized_expression=norm_expr,
        language=payload.language,
        alternative_spellings=clean_alts,
        contextual_definition=payload.contextual_definition,
        category=payload.category.upper().replace(" ", "_"),
        provenance=payload.provenance,
        confidence=payload.confidence,
        is_active=payload.is_active,
    )
    db.add(entry)
    db.flush()
    record_audit_event(
        db,
        action="CODEWORD_LEXICON_CREATED",
        resource_type="CODEWORD_ENTRY",
        resource_id=entry.id,
        actor=current_user,
        details={"language": entry.language, "category": entry.category, "is_active": entry.is_active},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(entry)
    return CodeWordEntryOut.model_validate(entry)


@codeword_router.put("/lexicon/{entry_id}", response_model=CodeWordEntryOut)
def update_lexicon_entry(
    entry_id: str,
    payload: CodeWordEntryUpdate,
    request: Request,
    current_user: User = Depends(require_permissions("alerts:manage")),
    db: Session = Depends(get_db),
):
    entry = db.query(CodeWordEntry).filter(CodeWordEntry.id == entry_id).first()
    if not entry:
        raise HTTPException(status_code=404, detail="Dictionary entry not found.")

    if payload.expression is not None:
        norm_expr = normalize_expression(payload.expression)
        if not norm_expr:
            raise HTTPException(status_code=400, detail="Expression must contain searchable characters.")
        entry.expression = payload.expression.strip()
        entry.normalized_expression = norm_expr
    if payload.language is not None:
        entry.language = payload.language
    if payload.alternative_spellings is not None:
        entry.alternative_spellings = [
            a.strip() for a in payload.alternative_spellings if isinstance(a, str) and a.strip()
        ]
    if payload.contextual_definition is not None:
        entry.contextual_definition = payload.contextual_definition.strip()
    if payload.category is not None:
        entry.category = payload.category.strip().upper().replace(" ", "_")
    if payload.provenance is not None:
        entry.provenance = payload.provenance.strip()
    if payload.confidence is not None:
        entry.confidence = payload.confidence
    if payload.is_active is not None:
        entry.is_active = payload.is_active

    record_audit_event(
        db,
        action="CODEWORD_LEXICON_UPDATED",
        resource_type="CODEWORD_ENTRY",
        resource_id=entry.id,
        actor=current_user,
        details={"language": entry.language, "category": entry.category, "is_active": entry.is_active},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(entry)
    return CodeWordEntryOut.model_validate(entry)


@codeword_router.delete("/lexicon/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_lexicon_entry(
    entry_id: str,
    request: Request,
    current_user: User = Depends(require_permissions("alerts:manage")),
    db: Session = Depends(get_db),
):
    entry = db.query(CodeWordEntry).filter(CodeWordEntry.id == entry_id).first()
    if not entry:
        raise HTTPException(status_code=404, detail="Dictionary entry not found.")
    record_audit_event(
        db,
        action="CODEWORD_LEXICON_DELETED",
        resource_type="CODEWORD_ENTRY",
        resource_id=entry.id,
        actor=current_user,
        details={"language": entry.language, "category": entry.category},
        ip_address=request.client.host if request.client else None,
    )
    db.delete(entry)
    db.commit()
    return None


# ------------------------------------------------------------------------------
# Analysis History & Human Verification
# ------------------------------------------------------------------------------
@codeword_router.get("/history", response_model=List[CodeWordAnalysisOut])
def list_codeword_history(
    limit: int = Query(default=50, ge=1, le=200),
    source: Optional[str] = Query(default=None),
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    q = db.query(CodeWordAnalysis)
    if source and source.upper() in ("TEXT", "AUDIO"):
        q = q.filter(CodeWordAnalysis.analysis_source == source.upper())
    rows = q.order_by(CodeWordAnalysis.created_at.desc()).limit(limit).all()
    return [_serialize_analysis(r) for r in rows]


@codeword_router.get("/history/{analysis_id}", response_model=CodeWordAnalysisOut)
def get_codeword_analysis(
    analysis_id: str,
    current_user: User = Depends(require_permissions("alerts:view")),
    db: Session = Depends(get_db),
):
    record = db.query(CodeWordAnalysis).filter(CodeWordAnalysis.id == analysis_id).first()
    if not record:
        raise HTTPException(status_code=404, detail="Analysis record not found.")
    return _serialize_analysis(record)


@codeword_router.post("/history/{analysis_id}/review", response_model=CodeWordAnalysisOut)
def review_codeword_analysis(
    analysis_id: str,
    payload: CodeWordReviewRequest,
    request: Request,
    current_user: User = Depends(require_permissions("alerts:manage")),
    db: Session = Depends(get_db),
):
    record = db.query(CodeWordAnalysis).filter(CodeWordAnalysis.id == analysis_id).first()
    if not record:
        raise HTTPException(status_code=404, detail="Analysis record not found.")

    review = CodeWordReview(
        analysis_id=record.id,
        officer_id=current_user.id,
        decision=payload.decision,
        comments=(payload.comments or "").strip(),
    )
    db.add(review)
    record_audit_event(
        db,
        action="CODEWORD_ANALYSIS_REVIEWED",
        resource_type="CODEWORD_ANALYSIS",
        resource_id=record.id,
        actor=current_user,
        details={"decision": payload.decision},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    db.refresh(record)
    return _serialize_analysis(record)

