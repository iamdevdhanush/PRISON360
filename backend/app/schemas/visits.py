"""Pydantic v2 schemas for Prison Visit & Constable Allotment."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, EmailStr, Field


# --- Prisoner (Visit Module CRUD) ---
class VisitPrisonerCreate(BaseModel):
    prisoner_code: str = Field(..., min_length=2, max_length=40)
    full_name: str = Field(..., min_length=2, max_length=160)
    photo_url: Optional[str] = Field(default=None, max_length=500)
    age: Optional[int] = Field(default=None, ge=18, le=120)
    gender: Optional[str] = Field(default=None, max_length=20)
    block_ward: str = Field(default="", max_length=80)
    cell_number: str = Field(default="", max_length=40)
    crime_category: str = Field(default="", max_length=80)
    ipc_sections: str = Field(default="", max_length=160)
    case_number: str = Field(default="", max_length=100)
    custody_type: str = Field(default="Under-trial", max_length=40)
    risk_level: str = Field(default="STANDARD", max_length=20)
    admin_notes: str = Field(default="")
    prison_id: Optional[str] = None


class VisitPrisonerUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=160)
    photo_url: Optional[str] = Field(default=None, max_length=500)
    age: Optional[int] = Field(default=None, ge=18, le=120)
    gender: Optional[str] = Field(default=None, max_length=20)
    block_ward: Optional[str] = Field(default=None, max_length=80)
    cell_number: Optional[str] = Field(default=None, max_length=40)
    crime_category: Optional[str] = Field(default=None, max_length=80)
    ipc_sections: Optional[str] = Field(default=None, max_length=160)
    case_number: Optional[str] = Field(default=None, max_length=100)
    custody_type: Optional[str] = Field(default=None, max_length=40)
    risk_level: Optional[str] = Field(default=None, max_length=20)
    admin_notes: Optional[str] = None
    is_active: Optional[bool] = None


class VisitPrisonerOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    prisoner_code: str
    official_ref: str = ""
    full_name: str
    photo_url: Optional[str] = None
    age: Optional[int] = None
    gender: Optional[str] = None
    block_ward: str
    cell_number: str
    crime_category: str = ""
    ipc_sections: str = ""
    case_number: str = ""
    custody_type: str = "Under-trial"
    risk_level: str = "STANDARD"
    admin_notes: str
    record_status: str
    is_active: bool
    prison_id: str
    created_at: datetime


# --- Visitor ---
class VisitorCreate(BaseModel):
    visitor_code: str = Field(..., min_length=2, max_length=40)
    full_name: str = Field(..., min_length=2, max_length=160)
    phone: str = Field(..., min_length=5, max_length=30)
    relationship_type: str = Field(..., min_length=2, max_length=80)
    id_proof_type: str = Field(..., min_length=2, max_length=60)
    id_proof_number: str = Field(..., min_length=2, max_length=80)


class VisitorUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=160)
    phone: Optional[str] = Field(default=None, min_length=5, max_length=30)
    relationship_type: Optional[str] = Field(default=None, min_length=2, max_length=80)
    id_proof_type: Optional[str] = Field(default=None, min_length=2, max_length=60)
    id_proof_number: Optional[str] = Field(default=None, min_length=2, max_length=80)
    is_active: Optional[bool] = None


class VisitorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    visitor_code: str
    full_name: str
    phone: str
    relationship_type: str
    id_proof_type: str
    id_proof_number: str
    is_active: bool
    created_at: datetime


# --- Constable (with Login) ---
class ConstableCreate(BaseModel):
    constable_code: str = Field(..., min_length=2, max_length=40)
    full_name: str = Field(..., min_length=2, max_length=160)
    badge_number: str = Field(..., min_length=2, max_length=40)
    phone: str = Field(default="", max_length=30)
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)


class ConstableUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=160)
    badge_number: Optional[str] = Field(default=None, min_length=2, max_length=40)
    phone: Optional[str] = Field(default=None, max_length=30)
    password: Optional[str] = Field(default=None, min_length=8, max_length=128)
    is_active: Optional[bool] = None


class ConstableOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    constable_code: str
    user_id: str
    email: str = ""
    full_name: str
    badge_number: str
    phone: str
    is_active: bool
    created_at: datetime


# --- Duty Shift ---
class DutyShiftCreate(BaseModel):
    constable_id: str
    start_time: datetime
    end_time: datetime


class DutyShiftUpdate(BaseModel):
    start_time: Optional[datetime] = None
    end_time: Optional[datetime] = None
    is_active: Optional[bool] = None


class DutyShiftOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    constable_id: str
    constable_name: str = ""
    constable_code: str = ""
    start_time: datetime
    end_time: datetime
    is_active: bool
    created_at: datetime


# --- Meeting Room ---
class RoomCreate(BaseModel):
    room_number: str = Field(..., min_length=1, max_length=40)
    location: str = Field(..., min_length=2, max_length=160)
    is_active: bool = True


class RoomUpdate(BaseModel):
    room_number: Optional[str] = Field(default=None, min_length=1, max_length=40)
    location: Optional[str] = Field(default=None, min_length=2, max_length=160)
    is_active: Optional[bool] = None


class RoomOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    room_number: str
    location: str
    is_active: bool
    created_at: datetime


# --- Availability & Assignments ---
class AvailabilityOut(BaseModel):
    start_time: datetime
    end_time: datetime
    free_rooms: List[RoomOut]
    free_constables: List[ConstableOut]
    rooms_empty_reason: Optional[str] = None
    constables_empty_reason: Optional[str] = None


class AssignmentCreate(BaseModel):
    prisoner_id: str
    visitor_id: str
    constable_id: str
    room_id: str
    start_time: datetime
    duration_minutes: int = Field(default=30, ge=5, le=240)
    visit_purpose: str = Field(default="", max_length=500)
    idempotency_key: str = Field(..., min_length=8, max_length=100)


class AssignmentCancelRequest(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


class AssignmentReassignRequest(BaseModel):
    constable_id: Optional[str] = None
    room_id: Optional[str] = None
    reason: str = Field(..., min_length=3, max_length=500)


class AssignmentHistoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    assignment_id: str
    actor_id: Optional[str] = None
    actor_name: str
    actor_role: str
    action: str
    old_value: Dict[str, Any]
    new_value: Dict[str, Any]
    reason: str
    created_at: datetime


class AssignmentOut(BaseModel):
    id: str
    assignment_code: str
    prisoner_id: str
    prisoner_code: str
    prisoner_name: str
    prisoner_photo_url: Optional[str] = None
    prisoner_age: Optional[int] = None
    prisoner_gender: Optional[str] = None
    prisoner_block: str
    prisoner_cell: str
    prisoner_notes: str = ""
    visitor_id: str
    visitor_code: str
    visitor_name: str
    visitor_phone: str = ""
    visitor_relationship: str = ""
    visitor_id_proof_type: str = ""
    visitor_id_proof_number: str = ""
    constable_id: str
    constable_code: str
    constable_name: str
    constable_badge: str
    room_id: str
    room_number: str
    room_location: str
    start_time: datetime
    end_time: datetime
    status: str
    visit_purpose: str = ""
    cancel_reason: str
    visitor_checked_in_at: Optional[datetime] = None
    has_gate_pass: bool = False
    created_at: datetime
    updated_at: datetime


class NotificationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    assignment_id: Optional[str] = None
    title: str
    message: str
    is_read: bool
    created_at: datetime


class BroadcastNotificationRequest(BaseModel):
    title: Optional[str] = Field(default=None, max_length=160)
    message: Optional[str] = Field(default=None, max_length=1000)
    target_mode: str = Field(default="ON_DUTY")  # ON_DUTY | ON_DUTY_FREE | ALL_ACTIVE | SPECIFIC
    constable_id: Optional[str] = None
    prisoner_id: Optional[str] = None
    visitor_id: Optional[str] = None
    room_id: Optional[str] = None
    note: str = Field(default="", max_length=500)


class BroadcastRecipientOut(BaseModel):
    constable_code: str
    full_name: str
    badge_number: str


class BroadcastNotificationOut(BaseModel):
    sent_count: int
    recipients: List[BroadcastRecipientOut]


class IntegrationAssignmentOut(BaseModel):
    assignmentId: str
    prisonerId: str
    visitorId: str
    constableId: str
    roomId: str
    status: str
    startTime: datetime
    endTime: datetime
