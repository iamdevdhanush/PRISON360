"""SQLAlchemy database engine and session management.

Supports PostgreSQL in production via DATABASE_URL and gracefully falls back
to SQLite for zero-config local hackathon development.
"""

import importlib.util
from collections.abc import Generator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import get_settings


class Base(DeclarativeBase):
    """Declarative base for all ORM models."""


settings = get_settings()

# Normalize Render / Railway / Heroku style postgres:// or postgresql:// URLs for SQLAlchemy
# Prefer psycopg v3 if installed locally, otherwise fall back to psycopg2 (cloud/Render).
_db_url = settings.database_url
_pg_driver = "psycopg" if importlib.util.find_spec("psycopg") else "psycopg2"
if _db_url.startswith("postgres://"):
    _db_url = f"postgresql+{_pg_driver}://" + _db_url[len("postgres://") :]
elif _db_url.startswith("postgresql://"):
    _db_url = f"postgresql+{_pg_driver}://" + _db_url[len("postgresql://") :]

connect_args = {"check_same_thread": False} if settings.is_sqlite else {}
engine = create_engine(
    _db_url,
    connect_args=connect_args,
    pool_pre_ping=True,
    future=True,
)

if settings.is_sqlite:
    @event.listens_for(engine, "connect")
    def _enable_sqlite_fks(dbapi_conn, _connection_record):
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.close()

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)


def ensure_additive_columns() -> None:
    """Safely add newly introduced nullable/defaulted columns without wiping existing data."""
    from sqlalchemy import inspect, text

    additions = {
        "transcript_segments": [
            ("speaker_uncertainty", "BOOLEAN DEFAULT TRUE"),
            ("source_language_code", "VARCHAR(20)"),
            ("text_mode", "VARCHAR(30) DEFAULT 'ORIGINAL'"),
            ("translated_text", "TEXT"),
        ],
        "detections": [
            ("surrounding_context", "TEXT DEFAULT ''"),
            ("english_translation", "TEXT"),
            ("evidence_strength", "VARCHAR(40) DEFAULT 'RULE_BASED_SCORE'"),
        ],
        "prisoners": [
            ("cell_number", "VARCHAR(40) DEFAULT ''"),
            ("cell_id", "VARCHAR(36)"),
            ("photo_url", "VARCHAR(500)"),
            ("age", "INTEGER"),
            ("gender", "VARCHAR(20)"),
            ("crime_category", "VARCHAR(80) DEFAULT ''"),
            ("ipc_sections", "VARCHAR(160) DEFAULT ''"),
            ("case_number", "VARCHAR(100) DEFAULT ''"),
            ("custody_type", "VARCHAR(40) DEFAULT 'Under-trial'"),
            ("risk_level", "VARCHAR(20) DEFAULT 'STANDARD'"),
            ("is_active", "BOOLEAN DEFAULT TRUE"),
        ],
        "recordings": [
            ("processing_progress", "INTEGER DEFAULT 0"),
            ("processing_stage", "VARCHAR(40) DEFAULT 'UPLOADED'"),
            ("assignment_id", "VARCHAR(36)"),
            ("visitor_id", "VARCHAR(36)"),
        ],
        "live_sessions": [
            ("visitor_id", "VARCHAR(36)"),
            ("assignment_id", "VARCHAR(36)"),
        ],
        "assignments": [
            ("visit_purpose", "TEXT DEFAULT ''"),
            ("gate_pass_token", "VARCHAR(120)"),
            ("visitor_checked_in_at", "TIMESTAMPTZ" if not settings.is_sqlite else "DATETIME"),
        ],
        "detection_rules": [
            ("approval_status", "VARCHAR(20) DEFAULT 'APPROVED'"),
            ("proposed_by_id", "VARCHAR(36)"),
            ("reviewed_by_id", "VARCHAR(36)"),
            ("proposal_note", "TEXT DEFAULT ''"),
        ],
        "incidents": [
            ("escalated_by_id", "VARCHAR(36)"),
            ("escalated_at", "TIMESTAMPTZ" if not settings.is_sqlite else "DATETIME"),
            ("escalation_note", "TEXT DEFAULT ''"),
            ("closure_approved_by_id", "VARCHAR(36)"),
            ("closure_approved_at", "TIMESTAMPTZ" if not settings.is_sqlite else "DATETIME"),
            ("closure_note", "TEXT DEFAULT ''"),
        ],
    }
    inspector = inspect(engine)
    existing_tables = set(inspector.get_table_names())
    with engine.begin() as conn:
        for table, cols in additions.items():
            if table not in existing_tables:
                continue
            existing_cols = {c["name"] for c in inspector.get_columns(table)}
            for col_name, col_def in cols:
                if col_name not in existing_cols:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}"))


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency providing a scoped database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

