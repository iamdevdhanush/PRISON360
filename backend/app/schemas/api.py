"""Pydantic v2 API schemas for PRISON360."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class ORMBase(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# --- Auth ---
class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=4, max_length=128)


class RoleSummary(ORMBase):
    id: str
    code: str
    name: str
    description: str
    permissions: List[str] = Field(default_factory=list)


class UserSummary(ORMBase):
    id: str
    email: str
    full_name: str
    badge_number: Optional[str] = None
    facility: str
    prison_id: Optional[str] = None
    is_active: bool
    last_login_at: Optional[datetime] = None
    created_at: datetime
    role: RoleSummary


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in_minutes: int
    user: UserSummary


class UserCreateRequest(BaseModel):
    email: EmailStr
    full_name: str = Field(min_length=2, max_length=120)
    badge_number: Optional[str] = Field(default=None, max_length=40)
    facility: str = "Unassigned"
    prison_id: Optional[str] = None
    password: str = Field(min_length=8, max_length=128)
    role_code: str


class UserUpdateRequest(BaseModel):
    full_name: Optional[str] = None
    badge_number: Optional[str] = None
    facility: Optional[str] = None
    prison_id: Optional[str] = None
    role_code: Optional[str] = None
    is_active: Optional[bool] = None


# --- Audio Sources ---
class AudioSourceOut(ORMBase):
    id: str
    code: str
    name: str
    source_type: str
    facility_zone: str
    adapter_type: str
    endpoint_uri: Optional[str] = None
    authorisation_ref: str
    is_authorised: bool
    is_active: bool
    health_status: str
    last_heartbeat_at: Optional[datetime] = None
    created_at: datetime


class AudioSourceCreate(BaseModel):
    code: str = Field(min_length=2, max_length=50)
    name: str = Field(min_length=2, max_length=120)
    source_type: str = "TELEPHONY_ADAPTER"
    facility_zone: str
    adapter_type: str = "sip_authorised_trunk"
    endpoint_uri: Optional[str] = None
    authorisation_ref: str = Field(min_length=3, max_length=120)
    is_authorised: bool = True


# --- Transcript & Detections ---
class TranscriptSegmentOut(ORMBase):
    id: str
    recording_id: Optional[str] = None
    live_session_id: Optional[str] = None
    segment_index: int
    start_time_sec: float
    end_time_sec: float
    speaker_label: str
    speaker_uncertainty: bool = True
    language_code: str
    language_label: str
    source_language_code: Optional[str] = None
    text_mode: str = "ORIGINAL"
    text: str
    translated_text: Optional[str] = None
    asr_confidence: Optional[float] = None
    is_flagged: bool
    created_at: datetime


class DetectionOut(ORMBase):
    id: str
    recording_id: Optional[str] = None
    live_session_id: Optional[str] = None
    segment_id: Optional[str] = None
    category_code: str
    category_name: str
    priority: str
    context_classification: str
    transcript_excerpt: str
    surrounding_context: str = ""
    english_translation: Optional[str] = None
    start_time_sec: float
    end_time_sec: float
    language_code: str
    confidence: Optional[float] = None
    evidence_strength: str = "RULE_BASED_SCORE"
    explanation: str
    matched_signals: List[str] = Field(default_factory=list)
    model_name: str
    config_version: int
    review_status: str
    is_demo_data: bool
    created_at: datetime


# --- Recordings ---
class RecordingOut(ORMBase):
    id: str
    reference_code: str
    title: str
    original_filename: str
    content_type: str
    file_size_bytes: int
    duration_seconds: float
    sample_rate: Optional[int] = None
    channels: Optional[int] = None
    integrity_hash_sha256: str
    facility_zone: str
    source_id: Optional[str] = None
    prisoner_id: Optional[str] = None
    prisoner_code: Optional[str] = None
    prisoner_name: Optional[str] = None
    visitor_id: Optional[str] = None
    visitor_code: Optional[str] = None
    visitor_name: Optional[str] = None
    assignment_id: Optional[str] = None
    participant_label: str
    consent_status: str
    processing_status: str
    processing_progress: int = 0
    processing_stage: str = "UPLOADED"
    processing_note: str
    review_status: str = "NONE"  # NONE | PENDING_REVIEW | IN_REVIEW | REVIEWED
    asr_engine_used: Optional[str] = None
    detected_languages: List[str] = Field(default_factory=list)
    waveform_peaks: List[float] = Field(default_factory=list)
    is_demo_data: bool
    retention_days: int
    recorded_at: Optional[datetime] = None
    created_at: datetime
    analyzed_at: Optional[datetime] = None
    has_audio_file: bool = False
    detection_count: int = 0
    segment_count: int = 0


class RecordingStatusOut(BaseModel):
    id: str
    reference_code: str
    processing_status: str
    processing_progress: int
    processing_stage: str
    processing_note: str
    review_status: str
    asr_engine_used: Optional[str] = None
    detected_languages: List[str] = Field(default_factory=list)
    segment_count: int = 0
    detection_count: int = 0
    analyzed_at: Optional[datetime] = None


class EvidenceNoteOut(ORMBase):
    id: str
    recording_id: str
    author_name: str
    note: str
    created_at: datetime


class EvidenceNoteCreate(BaseModel):
    note: str = Field(min_length=2, max_length=2000)


class RecordingDetailOut(RecordingOut):
    segments: List[TranscriptSegmentOut] = Field(default_factory=list)
    detections: List[DetectionOut] = Field(default_factory=list)
    evidence_notes: List[EvidenceNoteOut] = Field(default_factory=list)


class AnalyzeTextRequest(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    speaker_label: str = "Speaker A"
    start_time_sec: float = 0.0
    end_time_sec: float = 5.0


# --- Alerts ---
class AlertOut(ORMBase):
    id: str
    alert_code: str
    detection_id: str
    recording_id: Optional[str] = None
    live_session_id: Optional[str] = None
    conversation_id: Optional[str] = None
    call_id: Optional[str] = None
    audio_recording_id: Optional[str] = None
    category_code: str
    category_name: str
    priority: str
    status: str
    summary: str
    excerpt: str
    ai_explanation: str = ""
    surrounding_context: str = ""
    surrounding_segments: List[Dict[str, Any]] = Field(default_factory=list)
    timestamp_sec: float
    assigned_to_id: Optional[str] = None
    assigned_to_name: Optional[str] = None
    officer_remarks: str
    history: List[Dict[str, Any]] = Field(default_factory=list)
    acknowledged_at: Optional[datetime] = None
    resolved_at: Optional[datetime] = None
    is_demo_data: bool
    created_at: datetime


class AlertUpdateRequest(BaseModel):
    status: Optional[str] = None
    assigned_to_id: Optional[str] = None
    officer_remarks: Optional[str] = None


# --- Incidents ---
class IncidentOut(ORMBase):
    id: str
    reference_code: str
    alert_id: Optional[str] = None
    detection_id: Optional[str] = None
    recording_id: Optional[str] = None
    live_session_id: Optional[str] = None
    category_code: str
    category_name: str
    priority: str
    status: str
    title: str
    transcript_excerpt: str
    start_time_sec: float
    end_time_sec: float
    detection_metadata: Dict[str, Any] = Field(default_factory=dict)
    assigned_to_id: Optional[str] = None
    assigned_to_name: Optional[str] = None
    officer_remarks: str
    escalated_by_id: Optional[str] = None
    escalated_by_name: Optional[str] = None
    escalated_at: Optional[datetime] = None
    escalation_note: str = ""
    closure_approved_by_id: Optional[str] = None
    closure_approved_by_name: Optional[str] = None
    closure_approved_at: Optional[datetime] = None
    closure_note: str = ""
    review_history: List[Dict[str, Any]] = Field(default_factory=list)
    is_auto_generated: bool
    is_demo_data: bool
    created_at: datetime
    updated_at: datetime


class IncidentUpdateRequest(BaseModel):
    status: Optional[str] = None
    assigned_to_id: Optional[str] = None
    officer_remarks: Optional[str] = None


# --- Detection Config ---
class DetectionCategoryOut(ORMBase):
    id: str
    code: str
    name: str
    description: str
    default_priority: str
    auto_incident_enabled: bool
    is_enabled: bool
    sort_order: int


class DetectionCategoryUpdate(BaseModel):
    default_priority: Optional[str] = None
    auto_incident_enabled: Optional[bool] = None
    is_enabled: Optional[bool] = None
    description: Optional[str] = None


class DetectionRuleOut(ORMBase):
    id: str
    category_code: str
    language_code: str
    phrase: str
    rule_type: str
    weight: float
    requires_context: bool
    is_enabled: bool
    approval_status: str = "APPROVED"
    proposed_by_id: Optional[str] = None
    reviewed_by_id: Optional[str] = None
    proposal_note: str = ""
    version: int
    updated_at: datetime


class DetectionRuleCreate(BaseModel):
    category_code: str
    language_code: str = "multi"
    phrase: str = Field(min_length=2, max_length=200)
    rule_type: str = "INDICATOR_PHRASE"
    weight: float = Field(default=0.55, ge=0.0, le=1.0)
    requires_context: bool = True
    is_enabled: bool = True


class DetectionRulePropose(BaseModel):
    category_code: str
    language_code: str = "multi"
    phrase: str = Field(min_length=2, max_length=200)
    rule_type: str = "INDICATOR_PHRASE"  # INDICATOR_PHRASE | FALSE_ALARM_NOTE
    weight: float = Field(default=0.60, ge=0.0, le=1.0)
    proposal_note: str = Field(default="", max_length=500)


class DetectionRuleReview(BaseModel):
    decision: str  # APPROVED | REJECTED
    review_note: str = Field(default="", max_length=500)
    weight: Optional[float] = Field(default=None, ge=0.0, le=1.0)


class DetectionRuleUpdate(BaseModel):
    phrase: Optional[str] = None
    language_code: Optional[str] = None
    rule_type: Optional[str] = None
    weight: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    requires_context: Optional[bool] = None
    is_enabled: Optional[bool] = None


# --- Live Sessions ---
class LiveSessionCreate(BaseModel):
    source_id: Optional[str] = None
    prison_id: Optional[str] = None
    prisoner_id: Optional[str] = None
    visitor_id: Optional[str] = None
    contact_id: Optional[str] = None
    consent_confirmed: bool = False
    notes: str = ""


# --- Prisons & Prisoner Management ---
class PrisonCreate(BaseModel):
    code: str = Field(min_length=2, max_length=40)
    name: str = Field(min_length=2, max_length=160)
    location: str = Field(default="", max_length=200)
    permissions_config: Dict[str, Any] = Field(default_factory=dict)


class PrisonUpdate(BaseModel):
    name: Optional[str] = None
    location: Optional[str] = None
    permissions_config: Optional[Dict[str, Any]] = None
    is_active: Optional[bool] = None


class PrisonOut(ORMBase):
    id: str
    code: str
    name: str
    location: str
    permissions_config: Dict[str, Any] = Field(default_factory=dict)
    is_active: bool
    created_at: datetime
    prisoner_count: int = 0
    officer_count: int = 0
    source_count: int = 0


class ApprovedContactCreate(BaseModel):
    contact_name: str = Field(min_length=2, max_length=160)
    relationship_type: str = Field(min_length=2, max_length=80)
    verified_reference: str = Field(default="", max_length=160)
    is_legal_privileged: bool = False
    notes: str = ""


class ApprovedContactUpdate(BaseModel):
    contact_name: Optional[str] = None
    relationship_type: Optional[str] = None
    verified_reference: Optional[str] = None
    is_legal_privileged: Optional[bool] = None
    approval_status: Optional[str] = None  # PENDING | APPROVED | SUSPENDED | REVOKED
    calling_permission_status: Optional[str] = None  # ALLOWED | RESTRICTED | BLOCKED
    notes: Optional[str] = None


class ApprovedContactOut(ORMBase):
    id: str
    contact_code: str
    prisoner_id: str
    contact_name: str
    relationship_type: str
    verified_reference: str
    is_legal_privileged: bool
    approval_status: str
    calling_permission_status: str
    verification_date: Optional[datetime] = None
    authorising_officer_name: str
    notes: str
    created_at: datetime
    updated_at: datetime


class PrisonerHistoryEventOut(ORMBase):
    id: str
    prisoner_id: str
    actor_email: str
    actor_role: str
    event_type: str
    summary: str
    previous_values: Dict[str, Any] = Field(default_factory=dict)
    new_values: Dict[str, Any] = Field(default_factory=dict)
    created_at: datetime


class PrisonCellCreate(BaseModel):
    prison_id: str
    block_ward: str = Field(min_length=1, max_length=80)
    cell_number: str = Field(min_length=1, max_length=40)
    capacity: int = Field(default=2, ge=1, le=50)
    cell_code: Optional[str] = Field(default=None, max_length=60)


class PrisonCellUpdate(BaseModel):
    capacity: Optional[int] = Field(default=None, ge=1, le=50)
    is_active: Optional[bool] = None


class CellOccupantSummary(BaseModel):
    id: str
    prisoner_code: str
    full_name: str
    record_status: str


class PrisonCellOut(ORMBase):
    id: str
    cell_code: str
    prison_id: str
    prison_code: str = ""
    block_ward: str
    cell_number: str
    capacity: int
    current_occupancy: int = 0
    available_beds: int = 0
    is_full: bool = False
    is_active: bool = True
    occupants: List[CellOccupantSummary] = Field(default_factory=list)


class CellTransferRequest(BaseModel):
    to_cell_id: str
    moved_at: Optional[datetime] = None
    reason: str = Field(min_length=3, max_length=400)
    approving_officer_id: Optional[str] = None
    approving_officer_name: Optional[str] = Field(default=None, max_length=160)


class CellMovementOut(ORMBase):
    id: str
    prisoner_id: str
    from_cell_id: Optional[str] = None
    from_block_ward: str = ""
    from_cell_number: str = ""
    to_cell_id: str
    to_block_ward: str
    to_cell_number: str
    moved_at: datetime
    reason: str = ""
    approving_officer_id: Optional[str] = None
    approving_officer_name: str = ""
    recorded_by_email: str = ""
    created_at: datetime


class PrisonerCreate(BaseModel):
    prisoner_code: Optional[str] = Field(default=None, max_length=40)
    official_ref: str = Field(min_length=2, max_length=80)
    full_name: str = Field(min_length=2, max_length=160)
    prison_id: str
    cell_id: Optional[str] = None
    block_ward: str = Field(default="", max_length=80)
    cell_number: str = Field(default="", max_length=40)
    crime_category: str = Field(default="", max_length=80)
    ipc_sections: str = Field(default="", max_length=160)
    case_number: str = Field(default="", max_length=100)
    custody_type: str = Field(default="Under-trial", max_length=40)
    risk_level: str = Field(default="STANDARD", max_length=20)
    admission_date: Optional[str] = Field(default=None, max_length=20)
    record_status: str = "ACTIVE"
    calling_allowed: bool = True
    calling_restriction_reason: str = ""
    admin_notes: str = ""


class PrisonerUpdate(BaseModel):
    official_ref: Optional[str] = None
    full_name: Optional[str] = None
    prison_id: Optional[str] = None
    cell_id: Optional[str] = None
    block_ward: Optional[str] = None
    cell_number: Optional[str] = None
    crime_category: Optional[str] = None
    ipc_sections: Optional[str] = None
    case_number: Optional[str] = None
    custody_type: Optional[str] = None
    risk_level: Optional[str] = None
    admission_date: Optional[str] = None
    record_status: Optional[str] = None
    calling_allowed: Optional[bool] = None
    calling_restriction_reason: Optional[str] = None
    admin_notes: Optional[str] = None


class PrisonerOut(ORMBase):
    id: str
    prisoner_code: str
    official_ref: str
    full_name: str
    prison_id: str
    prison_name: str = ""
    prison_code: str = ""
    cell_id: Optional[str] = None
    block_ward: str
    cell_number: str = ""
    cell_capacity: Optional[int] = None
    cell_occupancy: int = 0
    crime_category: str = ""
    ipc_sections: str = ""
    case_number: str = ""
    custody_type: str = "Under-trial"
    risk_level: str = "STANDARD"
    admission_date: Optional[str] = None
    record_status: str
    calling_allowed: bool
    calling_restriction_reason: str
    admin_notes: str
    created_at: datetime
    updated_at: datetime
    contact_count: int = 0
    approved_contact_count: int = 0


class LiveSessionOut(ORMBase):
    id: str
    session_code: str
    source_id: Optional[str] = None
    status: str
    consent_confirmed: bool
    notes: str
    duration_seconds: float
    chunks_received: int
    bytes_received: int
    started_at: datetime
    ended_at: Optional[datetime] = None
    is_demo_data: bool


# --- Audit Logs ---
class AuditLogOut(ORMBase):
    id: str
    actor_email: str
    actor_role: str
    action: str
    resource_type: str
    resource_id: Optional[str] = None
    details: Dict[str, Any] = Field(default_factory=dict)
    ip_address: Optional[str] = None
    created_at: datetime


# --- System Settings ---
class SystemSettingOut(ORMBase):
    key: str
    value: Dict[str, Any]
    description: str
    updated_at: datetime


class SystemSettingUpdate(BaseModel):
    value: Dict[str, Any]

