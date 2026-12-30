"""Additive migration: add code_word_entries, code_word_analyses, code_word_reviews.

Revision ID: c0d3w0rd0001
Revises: 770b52415bb3
Create Date: 2026-12-30 03:20:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c0d3w0rd0001"
down_revision: Union[str, Sequence[str], None] = "770b52415bb3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "code_word_entries",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("expression", sa.String(length=160), nullable=False),
        sa.Column("normalized_expression", sa.String(length=160), nullable=False),
        sa.Column("language", sa.String(length=24), nullable=False),
        sa.Column("alternative_spellings", sa.JSON(), nullable=False),
        sa.Column("contextual_definition", sa.Text(), nullable=False),
        sa.Column("category", sa.String(length=80), nullable=False),
        sa.Column("provenance", sa.String(length=200), nullable=False),
        sa.Column("confidence", sa.Float(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_code_word_entries_normalized_expression", "code_word_entries", ["normalized_expression"])
    op.create_index("ix_code_word_entries_language", "code_word_entries", ["language"])
    op.create_index("ix_code_word_entries_category", "code_word_entries", ["category"])
    op.create_index("ix_code_word_entries_is_active", "code_word_entries", ["is_active"])
    op.create_index("ix_cw_entry_lang_active", "code_word_entries", ["language", "is_active"])

    op.create_table(
        "code_word_analyses",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("transcript_text", sa.Text(), nullable=False),
        sa.Column("language", sa.String(length=24), nullable=False),
        sa.Column("analysis_source", sa.String(length=24), nullable=False),
        sa.Column("lexicon_results", sa.JSON(), nullable=False),
        sa.Column("gemini_results", sa.JSON(), nullable=False),
        sa.Column("overall_status", sa.String(length=40), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_code_word_analyses_language", "code_word_analyses", ["language"])
    op.create_index("ix_code_word_analyses_analysis_source", "code_word_analyses", ["analysis_source"])
    op.create_index("ix_code_word_analyses_overall_status", "code_word_analyses", ["overall_status"])
    op.create_index("ix_code_word_analyses_created_at", "code_word_analyses", ["created_at"])
    op.create_index("ix_code_word_analyses_created_by", "code_word_analyses", ["created_by"])

    op.create_table(
        "code_word_reviews",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("analysis_id", sa.String(length=36), nullable=False),
        sa.Column("officer_id", sa.String(length=36), nullable=True),
        sa.Column("decision", sa.String(length=32), nullable=False),
        sa.Column("comments", sa.Text(), nullable=False),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["analysis_id"], ["code_word_analyses.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["officer_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_code_word_reviews_analysis_id", "code_word_reviews", ["analysis_id"])
    op.create_index("ix_code_word_reviews_officer_id", "code_word_reviews", ["officer_id"])
    op.create_index("ix_code_word_reviews_decision", "code_word_reviews", ["decision"])


def downgrade() -> None:
    op.drop_index("ix_code_word_reviews_decision", table_name="code_word_reviews")
    op.drop_index("ix_code_word_reviews_officer_id", table_name="code_word_reviews")
    op.drop_index("ix_code_word_reviews_analysis_id", table_name="code_word_reviews")
    op.drop_table("code_word_reviews")

    op.drop_index("ix_code_word_analyses_created_by", table_name="code_word_analyses")
    op.drop_index("ix_code_word_analyses_created_at", table_name="code_word_analyses")
    op.drop_index("ix_code_word_analyses_overall_status", table_name="code_word_analyses")
    op.drop_index("ix_code_word_analyses_analysis_source", table_name="code_word_analyses")
    op.drop_index("ix_code_word_analyses_language", table_name="code_word_analyses")
    op.drop_table("code_word_analyses")

    op.drop_index("ix_cw_entry_lang_active", table_name="code_word_entries")
    op.drop_index("ix_code_word_entries_is_active", table_name="code_word_entries")
    op.drop_index("ix_code_word_entries_category", table_name="code_word_entries")
    op.drop_index("ix_code_word_entries_language", table_name="code_word_entries")
    op.drop_index("ix_code_word_entries_normalized_expression", table_name="code_word_entries")
    op.drop_table("code_word_entries")

