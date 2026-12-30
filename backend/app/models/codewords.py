"""Independent SQLAlchemy models for the Code-Word Intelligence module.

Strictly isolated from existing Detection, Alert, Incident, Recording, and
TranscriptSegment tables so core PRISON360 workflows remain completely unchanged.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import List, Optional

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class CodeWordEntry(Base):
    """Curated dictionary entry for a locally defined or test-only coded expression."""

    __tablename__ = "code_word_entries"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    expression: Mapped[str] = mapped_column(String(160), nullable=False)
    normalized_expression: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    language: Mapped[str] = mapped_column(String(24), nullable=False, default="en", index=True)
    alternative_spellings: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    contextual_definition: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(String(80), nullable=False, default="CUSTOM_EXPRESSION", index=True)
    provenance: Mapped[str] = mapped_column(String(200), nullable=False, default="Officer Curated")
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=0.5)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow
    )

    __table_args__ = (
        Index("ix_cw_entry_lang_active", "language", "is_active"),
    )


class CodeWordAnalysis(Base):
    """Standalone analysis record produced by the Code-Word Intelligence pipeline."""

    __tablename__ = "code_word_analyses"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    transcript_text: Mapped[str] = mapped_column(Text, nullable=False)
    language: Mapped[str] = mapped_column(String(24), nullable=False, default="und", index=True)
    analysis_source: Mapped[str] = mapped_column(String(24), nullable=False, default="TEXT", index=True)  # TEXT | AUDIO
    lexicon_results: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    gemini_results: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    overall_status: Mapped[str] = mapped_column(String(40), nullable=False, default="NO_MATCH", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow, index=True)
    created_by: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True, index=True)

    reviews: Mapped[List["CodeWordReview"]] = relationship(
        "CodeWordReview",
        back_populates="analysis",
        cascade="all, delete-orphan",
        order_by="CodeWordReview.reviewed_at.desc()",
    )


class CodeWordReview(Base):
    """Officer human-verification decision stored strictly separate from AI output."""

    __tablename__ = "code_word_reviews"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    analysis_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("code_word_analyses.id", ondelete="CASCADE"), nullable=False, index=True
    )
    officer_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("users.id"), nullable=True, index=True)
    decision: Mapped[str] = mapped_column(String(32), nullable=False, index=True)  # CONFIRM | DISMISS | NEEDS_MORE_CONTEXT
    comments: Mapped[str] = mapped_column(Text, nullable=False, default="")
    reviewed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_utcnow)

    analysis: Mapped["CodeWordAnalysis"] = relationship("CodeWordAnalysis", back_populates="reviews")

