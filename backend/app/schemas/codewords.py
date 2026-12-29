"""Pydantic schemas for the independent Code-Word Intelligence module."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

ALLOWED_LANGUAGES = {"auto", "en", "kn", "hi", "ta", "te", "ml", "mr", "bn", "gu", "pa", "od", "kn-en", "hi-en", "ta-en", "und"}
ReviewDecision = Literal["CONFIRM", "DISMISS", "NEEDS_MORE_CONTEXT"]


def _validate_lang(value: str) -> str:
    norm = (value or "auto").strip().lower()
    if norm not in ALLOWED_LANGUAGES:
        raise ValueError(f"Unsupported language code '{value}'. Allowed: {', '.join(sorted(ALLOWED_LANGUAGES))}")
    return norm


# ------------------------------------------------------------------------------
# Lexicon Entries
# ------------------------------------------------------------------------------
class CodeWordEntryCreate(BaseModel):
    expression: str = Field(..., min_length=1, max_length=160)
    language: str = Field(default="en", max_length=24)
    alternative_spellings: List[str] = Field(default_factory=list, max_length=30)
    contextual_definition: str = Field(..., min_length=3, max_length=1200)
    category: str = Field(default="CUSTOM_EXPRESSION", min_length=2, max_length=80)
    provenance: str = Field(default="Officer Curated", min_length=2, max_length=200)
    confidence: float = Field(default=0.5, ge=0.0, le=1.0)
    is_active: bool = True

    @field_validator("language")
    @classmethod
    def check_language(cls, v: str) -> str:
        lang = _validate_lang(v)
        return "en" if lang == "auto" else lang

    @field_validator("expression", "contextual_definition", "category", "provenance")
    @classmethod
    def strip_required(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("Field cannot be blank.")
        return s


class CodeWordEntryUpdate(BaseModel):
    expression: Optional[str] = Field(default=None, min_length=1, max_length=160)
    language: Optional[str] = Field(default=None, max_length=24)
    alternative_spellings: Optional[List[str]] = Field(default=None, max_length=30)
    contextual_definition: Optional[str] = Field(default=None, min_length=3, max_length=1200)
    category: Optional[str] = Field(default=None, min_length=2, max_length=80)
    provenance: Optional[str] = Field(default=None, min_length=2, max_length=200)
    confidence: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    is_active: Optional[bool] = None

    @field_validator("language")
    @classmethod
    def check_language(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        lang = _validate_lang(v)
        return "en" if lang == "auto" else lang


class CodeWordEntryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    expression: str
    normalized_expression: str
    language: str
    alternative_spellings: List[str]
    contextual_definition: str
    category: str
    provenance: str
    confidence: float
    is_active: bool
    created_at: datetime
    updated_at: datetime


# ------------------------------------------------------------------------------
# Gemini Structured Validation Schema (untrusted model output ALWAYS validated)
# ------------------------------------------------------------------------------
class GeminiFinding(BaseModel):
    expression: str = Field(..., max_length=160)
    dictionary_match_present: bool = False
    supports_nonliteral_meaning: bool = False
    multiple_possible_meanings: bool = True
    sufficient_evidence: bool = False
    possible_interpretation: str = Field(default="", max_length=800)
    ordinary_literal_interpretation: str = Field(default="", max_length=800)
    uncertainty_explanation: str = Field(default="", max_length=800)
    additional_context_needed: str = Field(default="", max_length=600)


class GeminiStructuredResponse(BaseModel):
    findings: List[GeminiFinding] = Field(default_factory=list, max_length=25)
    summary_note: str = Field(default="", max_length=800)


# ------------------------------------------------------------------------------
# Analysis Request / Response
# ------------------------------------------------------------------------------
class CodeWordTextAnalyzeRequest(BaseModel):
    transcript_text: str = Field(..., min_length=1, max_length=15000)
    language: str = Field(default="auto", max_length=24)
    context_window: Optional[str] = Field(default=None, max_length=4000)

    @field_validator("transcript_text")
    @classmethod
    def check_text(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("Transcript text cannot be empty.")
        return s

    @field_validator("language")
    @classmethod
    def check_language(cls, v: str) -> str:
        return _validate_lang(v)


class CodeWordMatchOut(BaseModel):
    entry_id: Optional[str] = None
    expression: str
    matched_text: str
    language: str
    category: str
    provenance: str
    lexicon_definition: str
    excerpt: str
    status: str  # Potential Match | Ambiguous | Insufficient Context
    possible_interpretation: str
    ordinary_literal_interpretation: str
    uncertainty_explanation: str
    additional_context_needed: str
    context_cues: List[str] = Field(default_factory=list)
    occurrence_count: int = 1
    dictionary_confidence: Optional[float] = None
    source: str  # LEXICON | LEXICON+GEMINI | GEMINI_CANDIDATE


class CodeWordReviewRequest(BaseModel):
    decision: ReviewDecision
    comments: str = Field(default="", max_length=1500)


class CodeWordReviewOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    analysis_id: str
    officer_id: Optional[str] = None
    decision: str
    comments: str
    reviewed_at: datetime


class CodeWordAnalysisOut(BaseModel):
    id: str
    analysis_source: str
    transcript_text: str
    language: str
    language_label: str
    overall_status: str  # No Match | Potential Match | Ambiguous | Insufficient Context | Human Confirmed | Dismissed
    lexicon_match_status: str
    gemini_status: str
    gemini_summary: Optional[str] = None
    asr_engine: Optional[str] = None
    asr_status: Optional[str] = None
    asr_note: Optional[str] = None
    matches: List[CodeWordMatchOut] = Field(default_factory=list)
    uncertainty_notice: str
    review_status: str  # Pending Review | Human Confirmed | Dismissed | Needs More Context
    latest_review: Optional[CodeWordReviewOut] = None
    reviews: List[CodeWordReviewOut] = Field(default_factory=list)
    created_at: datetime
    created_by: Optional[str] = None


class CodeWordOverviewOut(BaseModel):
    total_analyses: int
    potential_expression_matches: int
    pending_officer_reviews: int
    confirmed_dictionary_matches: int
    active_lexicon_entries: int
    dismissed_analyses: int
    gemini_enabled: bool
    gemini_configured: bool
    gemini_model: str
    asr_provider: str
    external_transmission_notice: str

