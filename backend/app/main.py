"""FastAPI application entrypoint for PRISON360."""

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.call_router import call_router, call_ws_router
from app.api.codeword_router import codeword_router
from app.api.intelligence_router import intelligence_router
from app.api.integration_router import integration_router
from app.api.ops_router import ops_router
from app.api.annotations_router import annotations_router
from app.api.prisoners_router import prisoners_router
from app.api.router import api_router, ws_router
from app.api.vision_router import vision_router
from app.api.visitor_history_router import visitor_history_router
from app.api.visits_router import visits_router, visits_ws_router
from app.core.config import get_settings
from app.core.database import Base, SessionLocal, engine, ensure_additive_columns
from app.core.logging import configure_logging, get_logger
from app.db_seed import seed_database
from app.models import annotations as _annotations_models  # noqa: F401
from app.models import codewords as _codewords_models  # noqa: F401
from app.services.prison_records import bootstrap_facility_records_if_empty

settings = get_settings()
configure_logging(debug=settings.app_debug)
logger = get_logger("prison360.main")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    logger.info("startup_begin", app=settings.app_name, env=settings.app_env, sqlite=settings.is_sqlite)
    Base.metadata.create_all(bind=engine)
    ensure_additive_columns()
    db = SessionLocal()
    try:
        seed_database(db)
        bootstrap_facility_records_if_empty(db)
    finally:
        db.close()
    logger.info("startup_complete")
    yield
    logger.info("shutdown_complete")


app = FastAPI(
    title="PRISON360 API",
    description=(
        "AI-Powered Prison Voice Intelligence & Real-Time Threat Detection Platform "
        "(District Innovation Hackathon 2026 — Problem Statement 7). "
        "Decision-support only; human officer verification is mandatory."
    ),
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_origin_regex=settings.cors_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(api_router, prefix=settings.api_v1_prefix)
app.include_router(prisoners_router, prefix=settings.api_v1_prefix)
app.include_router(visits_router, prefix=settings.api_v1_prefix)
app.include_router(call_router, prefix=settings.api_v1_prefix)
app.include_router(intelligence_router, prefix=settings.api_v1_prefix)
app.include_router(codeword_router, prefix=settings.api_v1_prefix)
app.include_router(ops_router, prefix=settings.api_v1_prefix)
app.include_router(visitor_history_router, prefix=settings.api_v1_prefix)
app.include_router(annotations_router, prefix=settings.api_v1_prefix)
app.include_router(vision_router, prefix=settings.api_v1_prefix)
app.include_router(ws_router, prefix=settings.api_v1_prefix)
app.include_router(visits_ws_router, prefix=settings.api_v1_prefix)
app.include_router(call_ws_router, prefix=settings.api_v1_prefix)
app.include_router(integration_router)


@app.get("/", tags=["Health"])
def root():
    return {
        "product": "PRISON360",
        "tagline": "Listen. Understand. Detect. Verify.",
        "status": "operational",
        "docs": "/docs",
        "api_prefix": settings.api_v1_prefix,
    }

