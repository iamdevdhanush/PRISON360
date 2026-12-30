"""SQLAlchemy 2.0 ORM models for PRISON360."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import List, Optional

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    JSON,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Role(Base):
    __tablename__ = "roles"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="")
    permissions: Mapped[list] = mapped_column(JSON, default=list)
    is_system: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)

    users: Mapped[List["User"]] = relationship("User", back_populates="role")


class Prison(Base):
    __tablename__ = "prisons"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    location: Mapped[str] = mapped_column(String(200), default="")
    permissions_config: Mapped[dict] = mapped_column(JSON, default=dict)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    email: Mapped[str] = mapped_column(String(160), unique=True, index=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    badge_number: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    facility: Mapped[str] = mapped_column(String(120), default="Unassigned")
    prison_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("prisons.id"), nullable=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role_id: Mapped[str] = mapped_column(String(36), ForeignKey("roles.id"), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    last_login_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)

    role: Mapped["Role"] = relationship("Role", back_populates="users")


class Prisoner(Base):
    __tablename__ = "prisoners"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    prisoner_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    official_ref: Mapped[str] = mapped_column(String(80), index=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    prison_id: Mapped[str] = mapped_column(String(36), ForeignKey("prisons.id"), nullable=False, index=True)
    block_ward: Mapped[str] = mapped_column(String(80), default="")
    cell_number: Mapped[str] = mapped_column(String(40), default="")
    cell_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("prison_cells.id"), nullable=True, index=True)
    photo_url: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    age: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    gender: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    admission_date: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)  # ISO YYYY-MM-DD
    crime_category: Mapped[str] = mapped_column(String(80), default="")
    ipc_sections: Mapped[str] = mapped_column(String(160), default="")
    case_number: Mapped[str] = mapped_column(String(100), default="")
    custody_type: Mapped[str] = mapped_column(String(40), default="Under-trial")
    risk_level: Mapped[str] = mapped_column(String(20), default="STANDARD")
    record_status: Mapped[str] = mapped_column(
        String(30), default="ACTIVE", index=True
    )  # ACTIVE | TRANSFERRED | RELEASED | ARCHIVED
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    calling_allowed: Mapped[bool] = mapped_column(Boolean, default=True)
    calling_restriction_reason: Mapped[str] = mapped_column(Text, default="")
    admin_notes: Mapped[str] = mapped_column(Text, default="")
    created_by_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)

    prison: Mapped["Prison"] = relationship("Prison")
    cell: Mapped[Optional["PrisonCell"]] = relationship("PrisonCell", foreign_keys=[cell_id])
    contacts: Mapped[List["ApprovedContact"]] = relationship(
        "ApprovedContact", back_populates="prisoner", cascade="all, delete-orphan"
    )
    history_events: Mapped[List["PrisonerHistoryEvent"]] = relationship(
        "PrisonerHistoryEvent", back_populates="prisoner", cascade="all, delete-orphan"
    )
    cell_movements: Mapped[List["CellMovement"]] = relationship(
        "CellMovement", back_populates="prisoner", cascade="all, delete-orphan"
    )


class PrisonCell(Base):
    __tablename__ = "prison_cells"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    cell_code: Mapped[str] = mapped_column(String(60), unique=True, index=True, nullable=False)
    prison_id: Mapped[str] = mapped_column(String(36), ForeignKey("prisons.id"), nullable=False, index=True)
    block_ward: Mapped[str] = mapped_column(String(80), nullable=False)
    cell_number: Mapped[str] = mapped_column(String(40), nullable=False)
    capacity: Mapped[int] = mapped_column(Integer, default=2, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)

    prison: Mapped["Prison"] = relationship("Prison")


class CellMovement(Base):
    __tablename__ = "cell_movements"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    prisoner_id: Mapped[str] = mapped_column(String(36), ForeignKey("prisoners.id"), nullable=False, index=True)
    from_cell_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("prison_cells.id"), nullable=True)
    from_block_ward: Mapped[str] = mapped_column(String(80), default="")
    from_cell_number: Mapped[str] = mapped_column(String(40), default="")
    to_cell_id: Mapped[str] = mapped_column(String(36), ForeignKey("prison_cells.id"), nullable=False)
    to_block_ward: Mapped[str] = mapped_column(String(80), nullable=False)
    to_cell_number: Mapped[str] = mapped_column(String(40), nullable=False)
    moved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)
    reason: Mapped[str] = mapped_column(Text, default="")
    approving_officer_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    approving_officer_name: Mapped[str] = mapped_column(String(160), default="")
    recorded_by_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    recorded_by_email: Mapped[str] = mapped_column(String(160), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)

    prisoner: Mapped["Prisoner"] = relationship("Prisoner", back_populates="cell_movements")


class ApprovedContact(Base):
    __tablename__ = "approved_contacts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    contact_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    prisoner_id: Mapped[str] = mapped_column(String(36), ForeignKey("prisoners.id"), nullable=False, index=True)
    contact_name: Mapped[str] = mapped_column(String(160), nullable=False)
    relationship_type: Mapped[str] = mapped_column(String(80), nullable=False)
    verified_reference: Mapped[str] = mapped_column(String(160), default="")
    is_legal_privileged: Mapped[bool] = mapped_column(Boolean, default=False)
    approval_status: Mapped[str] = mapped_column(
        String(30), default="PENDING", index=True
    )  # PENDING | APPROVED | SUSPENDED | REVOKED
    calling_permission_status: Mapped[str] = mapped_column(
        String(30), default="RESTRICTED"
    )  # ALLOWED | RESTRICTED | BLOCKED
    verification_date: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    authorising_officer_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    authorising_officer_name: Mapped[str] = mapped_column(String(120), default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)

    prisoner: Mapped["Prisoner"] = relationship("Prisoner", back_populates="contacts")


class PrisonerHistoryEvent(Base):
    __tablename__ = "prisoner_history_events"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    prisoner_id: Mapped[str] = mapped_column(String(36), ForeignKey("prisoners.id"), nullable=False, index=True)
    actor_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    actor_email: Mapped[str] = mapped_column(String(160), default="system@prison360.local")
    actor_role: Mapped[str] = mapped_column(String(40), default="SYSTEM")
    event_type: Mapped[str] = mapped_column(String(60), nullable=False)
    summary: Mapped[str] = mapped_column(String(255), nullable=False)
    previous_values: Mapped[dict] = mapped_column(JSON, default=dict)
    new_values: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)

    prisoner: Mapped["Prisoner"] = relationship("Prisoner", back_populates="history_events")


class AudioSource(Base):
    __tablename__ = "audio_sources"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    code: Mapped[str] = mapped_column(String(50), unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    source_type: Mapped[str] = mapped_column(String(40), default="BROWSER_MIC_CONSENTED")
    facility_zone: Mapped[str] = mapped_column(String(120), default="")
    prison_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("prisons.id"), nullable=True, index=True)
    adapter_type: Mapped[str] = mapped_column(String(50), default="web_media_devices")
    endpoint_uri: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    authorisation_ref: Mapped[str] = mapped_column(String(120), default="DEMO-AUTH-PENDING")
    is_authorised: Mapped[bool] = mapped_column(Boolean, default=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    health_status: Mapped[str] = mapped_column(String(30), default="READY")  # READY | ACTIVE | OFFLINE | DEGRADED
    last_heartbeat_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class Recording(Base):
    __tablename__ = "recordings"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    reference_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    title: Mapped[str] = mapped_column(String(180), nullable=False)
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    storage_key: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    content_type: Mapped[str] = mapped_column(String(80), default="audio/wav")
    file_size_bytes: Mapped[int] = mapped_column(Integer, default=0)
    duration_seconds: Mapped[float] = mapped_column(Float, default=0.0)
    sample_rate: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    channels: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    integrity_hash_sha256: Mapped[str] = mapped_column(String(64), default="")
    facility_zone: Mapped[str] = mapped_column(String(120), default="Visitor Wing A")
    prison_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("prisons.id"), nullable=True, index=True)
    prisoner_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("prisoners.id"), nullable=True, index=True)
    visitor_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("visitors.id"), nullable=True, index=True)
    assignment_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("assignments.id"), nullable=True, index=True)
    contact_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("approved_contacts.id"), nullable=True)
    source_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("audio_sources.id"), nullable=True)
    participant_label: Mapped[str] = mapped_column(String(160), default="Unverified Participants (Call Booth)")
    consent_status: Mapped[str] = mapped_column(String(40), default="AUTHORISED_RECORDING")
    processing_status: Mapped[str] = mapped_column(
        String(30), default="UPLOADED"
    )  # UPLOADED | QUEUED | PROCESSING | COMPLETED | TRANSCRIPTION_PENDING | FAILED
    processing_progress: Mapped[int] = mapped_column(Integer, default=0)
    processing_stage: Mapped[str] = mapped_column(String(40), default="UPLOADED")
    processing_note: Mapped[str] = mapped_column(Text, default="")
    asr_engine_used: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    detected_languages: Mapped[list] = mapped_column(JSON, default=list)
    waveform_peaks: Mapped[list] = mapped_column(JSON, default=list)
    is_demo_data: Mapped[bool] = mapped_column(Boolean, default=False)
    retention_days: Mapped[int] = mapped_column(Integer, default=365)
    uploaded_by_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    recorded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    analyzed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    segments: Mapped[List["TranscriptSegment"]] = relationship(
        "TranscriptSegment", back_populates="recording", cascade="all, delete-orphan"
    )
    detections: Mapped[List["Detection"]] = relationship(
        "Detection", back_populates="recording", cascade="all, delete-orphan"
    )
    evidence_notes: Mapped[List["EvidenceNote"]] = relationship(
        "EvidenceNote", back_populates="recording", cascade="all, delete-orphan"
    )


class LiveSession(Base):
    __tablename__ = "live_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    session_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    source_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("audio_sources.id"), nullable=True)
    prison_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("prisons.id"), nullable=True, index=True)
    prisoner_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("prisoners.id"), nullable=True, index=True)
    visitor_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("visitors.id"), nullable=True, index=True)
    assignment_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("assignments.id"), nullable=True, index=True)
    contact_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("approved_contacts.id"), nullable=True)
    operator_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    status: Mapped[str] = mapped_column(
        String(30), default="WAITING"
    )  # WAITING | CONNECTING | RECEIVING | PROCESSING | INTERRUPTED | STOPPED
    consent_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    notes: Mapped[str] = mapped_column(Text, default="")
    duration_seconds: Mapped[float] = mapped_column(Float, default=0.0)
    chunks_received: Mapped[int] = mapped_column(Integer, default=0)
    bytes_received: Mapped[int] = mapped_column(Integer, default=0)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    is_demo_data: Mapped[bool] = mapped_column(Boolean, default=False)

    segments: Mapped[List["TranscriptSegment"]] = relationship(
        "TranscriptSegment", back_populates="live_session", cascade="all, delete-orphan"
    )


class TranscriptSegment(Base):
    __tablename__ = "transcript_segments"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    recording_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("recordings.id"), nullable=True, index=True)
    live_session_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("live_sessions.id"), nullable=True, index=True)
    segment_index: Mapped[int] = mapped_column(Integer, default=0)
    start_time_sec: Mapped[float] = mapped_column(Float, default=0.0)
    end_time_sec: Mapped[float] = mapped_column(Float, default=0.0)
    speaker_label: Mapped[str] = mapped_column(String(60), default="Speaker Unknown")
    speaker_uncertainty: Mapped[bool] = mapped_column(Boolean, default=True)
    language_code: Mapped[str] = mapped_column(String(20), default="und")  # kn | en | hi | kn-en | hi-en | kn-hi-en | und
    language_label: Mapped[str] = mapped_column(String(60), default="Undetermined")
    source_language_code: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    text_mode: Mapped[str] = mapped_column(String(30), default="ORIGINAL")  # ORIGINAL | ENGLISH_TRANSLATION | UNCERTAIN
    text: Mapped[str] = mapped_column(Text, nullable=False)
    translated_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    asr_confidence: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    is_flagged: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)

    recording: Mapped[Optional["Recording"]] = relationship("Recording", back_populates="segments")
    live_session: Mapped[Optional["LiveSession"]] = relationship("LiveSession", back_populates="segments")


class DetectionCategory(Base):
    __tablename__ = "detection_categories"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    code: Mapped[str] = mapped_column(String(50), unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="")
    default_priority: Mapped[str] = mapped_column(String(20), default="MEDIUM")  # CRITICAL | HIGH | MEDIUM | LOW | INFO
    auto_incident_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    is_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class DetectionConfigVersion(Base):
    __tablename__ = "detection_config_versions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    version_number: Mapped[int] = mapped_column(Integer, unique=True, nullable=False)
    summary: Mapped[str] = mapped_column(String(255), default="Configuration update")
    created_by_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class DetectionRule(Base):
    __tablename__ = "detection_rules"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    category_code: Mapped[str] = mapped_column(String(50), ForeignKey("detection_categories.code"), nullable=False)
    language_code: Mapped[str] = mapped_column(String(20), default="multi")
    phrase: Mapped[str] = mapped_column(String(200), nullable=False)
    rule_type: Mapped[str] = mapped_column(String(30), default="INDICATOR_PHRASE")  # INDICATOR_PHRASE | CONTEXT_MODIFIER | EXCLUSION | FALSE_ALARM_NOTE
    weight: Mapped[float] = mapped_column(Float, default=0.5)
    requires_context: Mapped[bool] = mapped_column(Boolean, default=True)
    is_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    approval_status: Mapped[str] = mapped_column(String(20), default="APPROVED")  # APPROVED | PROPOSED | REJECTED
    proposed_by_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    reviewed_by_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    proposal_note: Mapped[str] = mapped_column(Text, default="")
    version: Mapped[int] = mapped_column(Integer, default=1)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class Detection(Base):
    __tablename__ = "detections"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    recording_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("recordings.id"), nullable=True, index=True)
    live_session_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("live_sessions.id"), nullable=True, index=True)
    segment_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("transcript_segments.id"), nullable=True)
    category_code: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    category_name: Mapped[str] = mapped_column(String(120), nullable=False)
    priority: Mapped[str] = mapped_column(String(20), default="MEDIUM")
    context_classification: Mapped[str] = mapped_column(
        String(40), default="DIRECT_INDICATOR"
    )  # DIRECT_INDICATOR | REPORTED_SPEECH | HYPOTHETICAL | ROUTINE_CONTEXT
    transcript_excerpt: Mapped[str] = mapped_column(Text, nullable=False)
    surrounding_context: Mapped[str] = mapped_column(Text, default="")
    english_translation: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    start_time_sec: Mapped[float] = mapped_column(Float, default=0.0)
    end_time_sec: Mapped[float] = mapped_column(Float, default=0.0)
    language_code: Mapped[str] = mapped_column(String(20), default="und")
    confidence: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    evidence_strength: Mapped[str] = mapped_column(String(40), default="RULE_BASED_SCORE")
    explanation: Mapped[str] = mapped_column(Text, default="")
    matched_signals: Mapped[list] = mapped_column(JSON, default=list)
    model_name: Mapped[str] = mapped_column(String(80), default="contextual-rules-v1")
    config_version: Mapped[int] = mapped_column(Integer, default=1)
    review_status: Mapped[str] = mapped_column(String(30), default="PENDING_REVIEW")
    is_demo_data: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)

    recording: Mapped[Optional["Recording"]] = relationship("Recording", back_populates="detections")


class Alert(Base):
    __tablename__ = "alerts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    alert_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    detection_id: Mapped[str] = mapped_column(String(36), ForeignKey("detections.id"), nullable=False)
    recording_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("recordings.id"), nullable=True)
    live_session_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("live_sessions.id"), nullable=True)
    category_code: Mapped[str] = mapped_column(String(50), nullable=False)
    category_name: Mapped[str] = mapped_column(String(120), nullable=False)
    priority: Mapped[str] = mapped_column(String(20), default="MEDIUM", index=True)
    status: Mapped[str] = mapped_column(
        String(30), default="NEW", index=True
    )  # NEW | ACKNOWLEDGED | UNDER_REVIEW | ESCALATED | RESOLVED | FALSE_POSITIVE
    summary: Mapped[str] = mapped_column(String(255), nullable=False)
    excerpt: Mapped[str] = mapped_column(Text, default="")
    timestamp_sec: Mapped[float] = mapped_column(Float, default=0.0)
    assigned_to_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    officer_remarks: Mapped[str] = mapped_column(Text, default="")
    history: Mapped[list] = mapped_column(JSON, default=list)
    acknowledged_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    is_demo_data: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class Incident(Base):
    __tablename__ = "incidents"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    reference_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    alert_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("alerts.id"), nullable=True)
    detection_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("detections.id"), nullable=True)
    recording_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("recordings.id"), nullable=True)
    live_session_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("live_sessions.id"), nullable=True)
    category_code: Mapped[str] = mapped_column(String(50), nullable=False)
    category_name: Mapped[str] = mapped_column(String(120), nullable=False)
    priority: Mapped[str] = mapped_column(String(20), default="MEDIUM")
    status: Mapped[str] = mapped_column(
        String(30), default="PENDING_REVIEW", index=True
    )  # PENDING_REVIEW | UNDER_INVESTIGATION | ESCALATED | CLOSED_ACTION_TAKEN | CLOSED_NO_ISSUE | FALSE_POSITIVE
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    transcript_excerpt: Mapped[str] = mapped_column(Text, default="")
    start_time_sec: Mapped[float] = mapped_column(Float, default=0.0)
    end_time_sec: Mapped[float] = mapped_column(Float, default=0.0)
    detection_metadata: Mapped[dict] = mapped_column(JSON, default=dict)
    assigned_to_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    officer_remarks: Mapped[str] = mapped_column(Text, default="")
    escalated_by_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    escalated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    escalation_note: Mapped[str] = mapped_column(Text, default="")
    closure_approved_by_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    closure_approved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    closure_note: Mapped[str] = mapped_column(Text, default="")
    review_history: Mapped[list] = mapped_column(JSON, default=list)
    is_auto_generated: Mapped[bool] = mapped_column(Boolean, default=True)
    is_demo_data: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class EvidenceNote(Base):
    __tablename__ = "evidence_notes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    recording_id: Mapped[str] = mapped_column(String(36), ForeignKey("recordings.id"), nullable=False, index=True)
    author_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    author_name: Mapped[str] = mapped_column(String(120), default="System")
    note: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)

    recording: Mapped["Recording"] = relationship("Recording", back_populates="evidence_notes")


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    actor_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    actor_email: Mapped[str] = mapped_column(String(160), default="system@prison360.local")
    actor_role: Mapped[str] = mapped_column(String(40), default="SYSTEM")
    action: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    resource_type: Mapped[str] = mapped_column(String(50), nullable=False)
    resource_id: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    ip_address: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)


class SystemSetting(Base):
    __tablename__ = "system_settings"

    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)
    description: Mapped[str] = mapped_column(String(255), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


# ==============================================================================
# PRISON VISIT & CONSTABLE ALLOTMENT MODELS
# ==============================================================================


class Visitor(Base):
    __tablename__ = "visitors"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    visitor_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    phone: Mapped[str] = mapped_column(String(30), nullable=False, index=True)
    relationship_type: Mapped[str] = mapped_column(String(80), nullable=False)
    id_proof_type: Mapped[str] = mapped_column(String(60), nullable=False)
    id_proof_number: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class Constable(Base):
    __tablename__ = "constables"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    constable_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id"), unique=True, nullable=False)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    badge_number: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    phone: Mapped[str] = mapped_column(String(30), default="")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)

    user: Mapped["User"] = relationship("User")
    shifts: Mapped[List["DutyShift"]] = relationship(
        "DutyShift", back_populates="constable", cascade="all, delete-orphan"
    )


class DutyShift(Base):
    __tablename__ = "duty_shifts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    constable_id: Mapped[str] = mapped_column(String(36), ForeignKey("constables.id"), nullable=False, index=True)
    start_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    end_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)

    constable: Mapped["Constable"] = relationship("Constable", back_populates="shifts")


class Room(Base):
    __tablename__ = "rooms"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    room_number: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    location: Mapped[str] = mapped_column(String(160), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class Assignment(Base):
    __tablename__ = "assignments"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    assignment_code: Mapped[str] = mapped_column(String(40), unique=True, index=True, nullable=False)
    prisoner_id: Mapped[str] = mapped_column(String(36), ForeignKey("prisoners.id"), nullable=False, index=True)
    visitor_id: Mapped[str] = mapped_column(String(36), ForeignKey("visitors.id"), nullable=False, index=True)
    constable_id: Mapped[str] = mapped_column(String(36), ForeignKey("constables.id"), nullable=False, index=True)
    room_id: Mapped[str] = mapped_column(String(36), ForeignKey("rooms.id"), nullable=False, index=True)
    start_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    end_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    status: Mapped[str] = mapped_column(
        String(30), default="ASSIGNED", nullable=False, index=True
    )  # ASSIGNED | ACKNOWLEDGED | ARRIVED_AT_ROOM | COMPLETED | CANCELLED
    idempotency_key: Mapped[str] = mapped_column(String(100), unique=True, index=True, nullable=False)
    visit_purpose: Mapped[str] = mapped_column(Text, default="")
    cancel_reason: Mapped[str] = mapped_column(Text, default="")
    gate_pass_token: Mapped[Optional[str]] = mapped_column(String(120), unique=True, index=True, nullable=True)
    visitor_checked_in_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)

    prisoner: Mapped["Prisoner"] = relationship("Prisoner")
    visitor: Mapped["Visitor"] = relationship("Visitor")
    constable: Mapped["Constable"] = relationship("Constable")
    room: Mapped["Room"] = relationship("Room")
    history: Mapped[List["AssignmentHistory"]] = relationship(
        "AssignmentHistory", back_populates="assignment", cascade="all, delete-orphan"
    )


class AssignmentHistory(Base):
    __tablename__ = "assignment_history"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    assignment_id: Mapped[str] = mapped_column(String(36), ForeignKey("assignments.id"), nullable=False, index=True)
    actor_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    actor_name: Mapped[str] = mapped_column(String(120), default="")
    actor_role: Mapped[str] = mapped_column(String(40), default="")
    action: Mapped[str] = mapped_column(String(60), nullable=False)
    old_value: Mapped[dict] = mapped_column(JSON, default=dict)
    new_value: Mapped[dict] = mapped_column(JSON, default=dict)
    reason: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)

    assignment: Mapped["Assignment"] = relationship("Assignment", back_populates="history")


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    assignment_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("assignments.id"), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    is_read: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)

