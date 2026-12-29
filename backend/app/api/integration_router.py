"""External team integration API router (API key protected, minimal payload)."""

from __future__ import annotations

import secrets
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.repositories.visit_repo import VisitRepository
from app.schemas.visits import IntegrationAssignmentOut
from app.services.visit_service import as_utc

integration_router = APIRouter(prefix="/api/integration", tags=["External Integration"])


def _verify_integration_key(x_api_key: Optional[str] = Header(default=None, alias="X-API-Key")) -> None:
    expected = get_settings().integration_api_key
    if not x_api_key or not secrets.compare_digest(x_api_key, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-API-Key.",
        )


@integration_router.get(
    "/assignments/{assignment_id}",
    response_model=IntegrationAssignmentOut,
    dependencies=[Depends(_verify_integration_key)],
)
def get_integration_assignment(assignment_id: str, db: Session = Depends(get_db)):
    repo = VisitRepository(db)
    a = repo.get_assignment(assignment_id) or repo.get_assignment_by_code(assignment_id)
    if not a:
        raise HTTPException(status_code=404, detail="Assignment not found.")
    return IntegrationAssignmentOut(
        assignmentId=a.id,
        prisonerId=a.prisoner.prisoner_code,
        visitorId=a.visitor.visitor_code,
        constableId=a.constable.constable_code,
        roomId=a.room.room_number,
        status=a.status,
        startTime=as_utc(a.start_time),
        endTime=as_utc(a.end_time),
    )
