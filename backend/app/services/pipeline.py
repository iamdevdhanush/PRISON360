"""End-to-end analysis pipeline: segments -> language preservation -> context classification -> alerts -> incidents."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import List, Optional

from sqlalchemy.orm import Session

from app.models.entities import Alert, Detection, Incident, LiveSession, Recording, TranscriptSegment
from app.services.contextual_classifier import ClassificationOutput, get_contextual_classifier
from app.services.language_id import LANGUAGE_LABELS, identify_segment_language


def _short_code(prefix: str) -> str:
    return f"{prefix}-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:5].upper()}"


def analyze_and_persist_segment(
    db: Session,
    text: str,
    start_time_sec: float,
    end_time_sec: float,
    speaker_label: str = "Speaker Unknown",
    speaker_uncertainty: bool = True,
    asr_confidence: Optional[float] = None,
    recording: Optional[Recording] = None,
    live_session: Optional[LiveSession] = None,
    segment_index: int = 0,
    neighbor_context: str = "",
    source_language_code: Optional[str] = None,
    text_mode: str = "ORIGINAL",
    translated_text: Optional[str] = None,
    is_demo_data: bool = False,
) -> tuple[TranscriptSegment, Detection, Optional[Alert], Optional[Incident]]:
    """Persist a transcript segment with preserved source language, run contextual AI, and deduplicate alerts."""
    clean_text = (text or "").strip()
    norm_source = (source_language_code or "").split("-")[0].lower() or None

    # PHASE 1 FIX: Never overwrite spoken source language by running text-LID on translated English output!
    if text_mode == "ENGLISH_TRANSLATION" and norm_source and norm_source not in ("auto", "und"):
        lang_code = norm_source
        lang_label = LANGUAGE_LABELS.get(lang_code, f"{lang_code} (source)")
        resolved_translated = translated_text or clean_text
    else:
        lang = identify_segment_language(clean_text)
        if lang.code == "und" and norm_source and norm_source not in ("auto", "und"):
            lang_code = norm_source
            lang_label = LANGUAGE_LABELS.get(lang_code, norm_source)
        else:
            lang_code = lang.code
            lang_label = lang.label
        resolved_translated = translated_text

    classifier = get_contextual_classifier()
    if classifier is None:
        raise RuntimeError("Contextual AI classifier is unavailable.")
    result: ClassificationOutput = classifier.classify_segment(
        text=clean_text,
        language_code=lang_code,
        db=db,
        neighbor_context=neighbor_context,
    )

    segment = TranscriptSegment(
        recording_id=recording.id if recording else None,
        live_session_id=live_session.id if live_session else None,
        segment_index=segment_index,
        start_time_sec=round(float(start_time_sec), 2),
        end_time_sec=round(float(end_time_sec), 2),
        speaker_label=speaker_label,
        speaker_uncertainty=speaker_uncertainty,
        language_code=lang_code,
        language_label=lang_label,
        source_language_code=norm_source or lang_code,
        text_mode=text_mode,
        text=clean_text,
        translated_text=resolved_translated,
        asr_confidence=asr_confidence,
        is_flagged=result.should_alert or result.context_classification == "REPORTED_SPEECH",
    )
    db.add(segment)
    db.flush()

    detection = Detection(
        recording_id=recording.id if recording else None,
        live_session_id=live_session.id if live_session else None,
        segment_id=segment.id,
        category_code=result.category_code,
        category_name=result.category_name,
        priority=result.priority,
        context_classification=result.context_classification,
        transcript_excerpt=clean_text[:500],
        surrounding_context=(neighbor_context or "").strip()[:500],
        english_translation=resolved_translated[:500] if resolved_translated else None,
        start_time_sec=segment.start_time_sec,
        end_time_sec=segment.end_time_sec,
        language_code=lang_code,
        confidence=result.confidence,
        evidence_strength=result.evidence_strength,
        explanation=result.explanation,
        matched_signals=result.matched_signals,
        model_name=result.model_name,
        config_version=result.config_version,
        review_status="PENDING_REVIEW" if result.should_alert else "AUTO_ROUTINE",
        is_demo_data=is_demo_data,
    )
    db.add(detection)
    db.flush()

    alert: Optional[Alert] = None
    incident: Optional[Incident] = None
    now_iso = datetime.now(timezone.utc).isoformat()

    if result.should_alert:
        # Strict duplicate-alert guard per transcript segment AND recording/session window
        seg_dup = (
            db.query(Alert)
            .join(Detection, Alert.detection_id == Detection.id)
            .filter(Detection.segment_id == segment.id)
            .first()
        )
        dup_query = db.query(Alert).filter(
            Alert.category_code == result.category_code,
            Alert.timestamp_sec == segment.start_time_sec,
            Alert.excerpt == clean_text[:300],
        )
        if recording:
            dup_query = dup_query.filter(Alert.recording_id == recording.id)
        elif live_session:
            dup_query = dup_query.filter(Alert.live_session_id == live_session.id)
        existing_alert = seg_dup or dup_query.first()

        if existing_alert is None:
            source_label = recording.reference_code if recording else (live_session.session_code if live_session else "STREAM")
            mode_tag = " [EN translation]" if text_mode == "ENGLISH_TRANSLATION" else ""
            alert = Alert(
                alert_code=_short_code("ALT"),
                detection_id=detection.id,
                recording_id=recording.id if recording else None,
                live_session_id=live_session.id if live_session else None,
                category_code=result.category_code,
                category_name=result.category_name,
                priority=result.priority,
                status="NEW",
                summary=f"{result.category_name} indicator in {source_label}{mode_tag}",
                excerpt=clean_text[:300],
                timestamp_sec=segment.start_time_sec,
                history=[
                    {
                        "timestamp": now_iso,
                        "actor": "PRISON360 Detection Engine",
                        "action": "ALERT_CREATED",
                        "note": (
                            f"Preliminary {result.priority} alert generated ({result.model_name} v{result.config_version}, "
                            f"source language: {lang_code}, mode: {text_mode}, method: {result.evidence_strength}). "
                            "Requires human verification."
                        ),
                    }
                ],
                is_demo_data=is_demo_data,
            )
            db.add(alert)
            db.flush()

    if result.should_create_incident and alert is not None:
        source_label = recording.reference_code if recording else (live_session.session_code if live_session else "STREAM")
        incident = Incident(
            reference_code=_short_code("INC"),
            alert_id=alert.id,
            detection_id=detection.id,
            recording_id=recording.id if recording else None,
            live_session_id=live_session.id if live_session else None,
            category_code=result.category_code,
            category_name=result.category_name,
            priority=result.priority,
            status="PENDING_REVIEW",
            title=f"Pending Review: {result.category_name} ({source_label})",
            transcript_excerpt=clean_text[:500],
            start_time_sec=segment.start_time_sec,
            end_time_sec=segment.end_time_sec,
            detection_metadata={
                "model_name": result.model_name,
                "config_version": result.config_version,
                "indicator_strength_score": result.confidence,
                "evidence_strength": result.evidence_strength,
                "context_classification": result.context_classification,
                "source_language_code": lang_code,
                "text_mode": text_mode,
                "matched_signals": result.matched_signals,
                "disclaimer": "Auto-generated preliminary review record. Not a calibrated probability or confirmed criminal case.",
            },
            review_history=[
                {
                    "timestamp": now_iso,
                    "actor": "PRISON360 Detection Engine",
                    "action": "INCIDENT_REGISTERED",
                    "note": "Automatically registered for officer review based on configured alert criteria.",
                }
            ],
            is_auto_generated=True,
            is_demo_data=is_demo_data,
        )
        db.add(incident)
        db.flush()

    if recording:
        langs: List[str] = list(recording.detected_languages or [])
        if lang_code != "und" and lang_code not in langs:
            langs.append(lang_code)
            recording.detected_languages = langs

    return segment, detection, alert, incident
