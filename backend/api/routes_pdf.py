from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.api.deps import require_guard
from backend.api.routes_sos import serialize_sos
from backend.database.session import get_db
from backend.models import Alert, AlertEvent, SightingReport, User
from backend.models.entities import Jurisdiction, WildlifeSos
from backend.services.geography import authority_record
from backend.services.incident_pdf import wildlife_report_pdf, wildlife_sos_pdf

router = APIRouter(prefix="/api", tags=["authority PDFs"])
Language = Literal["en", "hi"]


@router.get("/reports/{report_id}/pdf", responses={200: {"content": {"application/pdf": {}}}})
def download_report(report_id: int, lang: Language = "en",
                    user: User = Depends(require_guard), db: Session = Depends(get_db)):
    report = authority_record(db, user, SightingReport, report_id)
    jurisdiction = db.get(Jurisdiction, report.jurisdiction_id) if report.jurisdiction_id else None
    alert_events = []
    if report.incident:
        alert_events = db.scalars(select(AlertEvent).join(Alert).where(Alert.incident_id == report.incident.id)
                                  .order_by(AlertEvent.created_at, AlertEvent.id)).all()
    return wildlife_report_pdf(report, jurisdiction, lang, alert_events)


@router.get("/sos/{identifier}/pdf", responses={200: {"content": {"application/pdf": {}}}})
def download_sos(identifier: UUID, lang: Language = "en",
                 user: User = Depends(require_guard), db: Session = Depends(get_db)):
    record = authority_record(db, user, WildlifeSos, str(identifier))
    return wildlife_sos_pdf(serialize_sos(record), lang)
