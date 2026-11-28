from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import selectinload
from sqlalchemy.orm import Session

from geospatial.risk_analysis import utcnow
from geospatial.species import REPORT_ANIMALS, SPECIES_ORDER

from backend.api.deps import require_guard, require_reviewer
from backend.api.utils import alert_payload
from backend.database.session import get_db
from backend.models import (
    Alert,
    AlertEvent,
    Detection,
    Guard,
    Incident,
    SightingReport,
    User,
)
from backend.models.entities import AlertRead, ReportRead
from backend.services.geography import authority_record, authority_scope
from backend.services.media import evidence_response
from backend.schemas.api import (
    AlertActionRequest,
    AlertAssignRequest,
    AlertResolveRequest,
    IncidentUpdateRequest,
    ReportRiskPreview,
    SightingStatusUpdate,
)
from backend.services.risk_service import get_settings, recalculate_all, score_report_incident
from backend.services.incident_lifecycle import (
    PENDING, close_alert, escalate_incident, report_incident_for_review, resolve_incident, review_report,
)
from backend.services.serializers import (
    iso,
    serialize_alert,
    serialize_incident,
    serialize_sighting,
)

router = APIRouter(prefix="/api", tags=["alerts"])

OPEN_STATUSES = ("active", "acknowledged", "responding")


@router.get("/alerts")
def list_alerts(
    status: list[str] | None = Query(default=None),
    severity: list[str] | None = Query(default=None),
    species: list[str] | None = Query(default=None),
    days: int = Query(default=30, ge=1, le=365),
    limit: int = Query(default=100, ge=1, le=300),
    db: Session = Depends(get_db),
    user: User = Depends(require_guard),
) -> dict:
    from backend.api.utils import query_list

    window = or_(Alert.status.in_(OPEN_STATUSES), Alert.created_at >= utcnow() - timedelta(days=days))
    scoped = select(Alert).where(authority_scope(db, user, Alert), window)
    query = scoped
    statuses = query_list(status)
    severities = query_list(severity)
    species_list = query_list(species)
    if statuses:
        query = query.where(Alert.status.in_(statuses))
    if severities:
        query = query.where(Alert.severity.in_(severities))
    if species_list:
        query = query.where(Alert.species.in_(species_list))
    alerts = db.scalars(
        query.order_by(Alert.priority_rank, Alert.created_at.desc(), Alert.id).limit(limit)
    ).all()

    all_in_window = db.scalars(scoped).all()
    counts = {
        "active": len([a for a in all_in_window if a.status == "active"]),
        "acknowledged": len([a for a in all_in_window if a.status == "acknowledged"]),
        "responding": len([a for a in all_in_window if a.status == "responding"]),
        "resolved": len([a for a in all_in_window if a.status == "resolved"]),
        "high": len([a for a in all_in_window if a.severity == "high"]),
        "total": len(all_in_window),
    }
    return {
        "items": [alert_payload(db, alert, include_detection=True) for alert in alerts],
        "summary": counts,
        "window_days": days,
        "workflow": [
            "Detection",
            "Geolocation",
            "Risk analysis",
            "Village identification",
            "Alert generation",
            "Guard notification",
            "Response tracking",
        ],
    }


@router.get("/alerts/{alert_id}")
def alert_detail(
    alert_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_guard),
) -> dict:
    alert = authority_record(db, user, Alert, alert_id)
    incident = db.get(Incident, alert.incident_id) if alert.incident_id else None
    report = db.get(SightingReport, incident.report_id) if incident and incident.report_id else None
    return {
        "alert": alert_payload(db, alert, include_events=True, include_detection=True),
        "incident": serialize_incident(incident) if incident else None,
        "report": serialize_sighting(report) if report else None,
    }


def _event(alert: Alert, kind: str, note: str, actor: str) -> None:
    alert.events.append(AlertEvent(kind=kind, note=note, actor=actor, created_at=utcnow()))


@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge_alert(
    alert_id: int,
    payload: AlertActionRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_guard),
) -> dict:
    alert = authority_record(db, user, Alert, alert_id, lock=True)
    if alert.status == "resolved":
        raise HTTPException(status_code=400, detail="This alert is already resolved.")
    if alert.acknowledged_at is None:
        alert.acknowledged_at = utcnow()
        alert.status = "acknowledged"
        _event(
            alert,
            "acknowledged",
            payload.note or "Alert acknowledged; field verification requested.",
            user.name,
        )
        db.commit()
    return {"alert": alert_payload(db, alert, include_events=True), "message": "Alert acknowledged."}


@router.post("/alerts/{alert_id}/assign")
def assign_alert(
    alert_id: int,
    payload: AlertAssignRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_reviewer),
) -> dict:
    alert = authority_record(db, user, Alert, alert_id, lock=True)
    guard = authority_record(db, user, Guard, payload.guard_id)
    if user.role != "admin":
        target = db.get(User, guard.user_id) if guard.user_id else None
        if not target or not db.scalar(select(Alert.id).where(
            Alert.id == alert.id, authority_scope(db, target, Alert),
        )):
            raise HTTPException(409, "The guard must be assigned to this alert's jurisdiction.")
    if alert.status == "resolved":
        raise HTTPException(400, "This alert is already resolved.")
    alert.assigned_guard_id = guard.id
    if alert.status == "active":
        alert.status = "acknowledged"
        alert.acknowledged_at = alert.acknowledged_at or utcnow()
    _event(
        alert,
        "assigned",
        payload.note or f"Reassigned to {guard.name} ({guard.badge_id}).",
        user.name,
    )
    db.commit()
    return {
        "alert": alert_payload(db, alert, include_events=True),
        "message": f"Alert assigned to {guard.name}.",
    }


@router.post("/alerts/{alert_id}/resolve")
def resolve_alert(
    alert_id: int,
    payload: AlertResolveRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_guard),
) -> dict:
    alert = authority_record(db, user, Alert, alert_id)
    if alert.incident_id is not None:
        incident = authority_record(db, user, Incident, alert.incident_id, lock=True)
        resolve_incident(db, incident, user, payload.note, payload.citizen_note)
    else:
        alert = authority_record(db, user, Alert, alert_id, lock=True)
        note = (payload.note or "").strip() or "Field team closed the alert after verification."
        if "\x00" in note:
            raise HTTPException(400, "Remove invalid characters from the resolution notes.")
        close_alert(db, alert, note, user.name, utcnow())
    db.commit()
    return {"alert": alert_payload(db, alert, include_events=True), "message": "Alert resolved."}


@router.post("/alerts/{alert_id}/respond")
def mark_responding(
    alert_id: int,
    payload: AlertActionRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_guard),
) -> dict:
    alert = authority_record(db, user, Alert, alert_id, lock=True)
    if alert.status == "resolved":
        raise HTTPException(status_code=400, detail="This alert is already resolved.")
    alert.status = "responding"
    alert.acknowledged_at = alert.acknowledged_at or utcnow()
    _event(
        alert,
        "responding",
        payload.note or "Patrol is responding to the alert.",
        user.name,
    )
    db.commit()
    return {"alert": alert_payload(db, alert, include_events=True), "message": "Response recorded."}


@router.get("/incidents")
def list_incidents(
    status: list[str] | None = Query(default=None),
    category: list[str] | None = Query(default=None),
    days: int = Query(default=90, ge=1, le=365),
    db: Session = Depends(get_db),
    user: User = Depends(require_guard),
) -> dict:
    from backend.api.utils import query_list

    query = select(Incident).where(authority_scope(db, user, Incident),
                                   Incident.created_at >= utcnow() - timedelta(days=days))
    statuses = query_list(status)
    categories = query_list(category)
    if statuses:
        query = query.where(Incident.status.in_(statuses))
    if categories:
        query = query.where(Incident.category.in_(categories))
    incidents = db.scalars(query.order_by(Incident.created_at.desc())).all()
    return {
        "items": [serialize_incident(incident) for incident in incidents],
        "summary": {
            "open": len([i for i in incidents if i.status == "open"]),
            "verified": len([i for i in incidents if i.status == "verified"]),
            "resolved": len([i for i in incidents if i.status == "resolved"]),
            "dismissed": len([i for i in incidents if i.status == "dismissed"]),
            "total": len(incidents),
        },
    }


@router.get("/incidents/{incident_id}")
def incident_detail(incident_id: int, db: Session = Depends(get_db), user: User = Depends(require_guard)):
    incident = authority_record(db, user, Incident, incident_id)
    report = db.get(SightingReport, incident.report_id) if incident.report_id else None
    alert = db.scalar(select(Alert).where(Alert.incident_id == incident.id))
    return {
        "incident": serialize_incident(incident),
        "report": serialize_sighting(report) if report else None,
        "alert": alert_payload(db, alert, include_events=True) if alert else None,
    }


@router.patch("/incidents/{incident_id}")
def update_incident(
    incident_id: int,
    payload: IncidentUpdateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_guard),
) -> dict:
    incident = authority_record(db, user, Incident, incident_id, lock=True)
    if payload.risk_level is not None:
        if payload.status is not None or payload.verified is not None:
            raise HTTPException(400, "Escalate risk separately from status changes.")
        escalate_incident(db, incident, user, payload.risk_level, payload.risk_reason)
    elif payload.status == "resolved":
        if incident.report_id is not None and payload.verified is False:
            raise HTTPException(409, "An approved incident must remain verified.")
        if incident.report_id is None and incident.status != "resolved" and payload.verified is not None:
            incident.verified = payload.verified
        resolve_incident(db, incident, user, payload.note, payload.citizen_note)
    elif incident.report_id is not None or incident.status == "resolved":
        if payload.status not in {None, incident.status} or payload.verified not in {None, incident.verified}:
            raise HTTPException(409, "This incident cannot change to that status.")
    else:
        if user.role != "admin":
            raise HTTPException(403, "Only central administrators can edit standalone incident verification.")
        if payload.status:
            incident.status = payload.status
        if payload.verified is not None:
            incident.verified = payload.verified
            if payload.verified and incident.status == "open":
                incident.status = "verified"
        recalculate_all(db, commit=False)
    db.commit()
    return {"incident": serialize_incident(incident), "message": "Incident updated."}


@router.get("/reports")
def list_reports(
    status: list[str] | None = Query(default=None),
    category: list[str] | None = Query(default=None),
    unread_only: bool = False,
    unassigned_only: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(require_guard),
) -> dict:
    from backend.api.utils import query_list

    query = select(SightingReport).where(authority_scope(db, user, SightingReport)).options(
        selectinload(SightingReport.incident), selectinload(SightingReport.village),
    )
    if unassigned_only:
        if user.role != "admin":
            raise HTTPException(403, "The central review queue is available to central administrators.")
        query = query.where(SightingReport.jurisdiction_id.is_(None), SightingReport.status.in_(PENDING))
    statuses = query_list(status)
    categories = query_list(category)
    if statuses:
        query = query.where(SightingReport.status.in_(statuses))
    if categories:
        query = query.where(SightingReport.category.in_(categories))
    read = set(db.scalars(select(ReportRead.report_id).where(ReportRead.user_id == user.id)))
    if unread_only:
        query = query.where(~SightingReport.id.in_(read), SightingReport.is_simulated.is_(False))
    reports = db.scalars(query.order_by(SightingReport.created_at.desc())).all()
    return {
        "items": [dict(serialize_sighting(report), unread=report.id not in read) for report in reports],
        "species": [{"key": key, "name": animal["name"]} for key, animal in REPORT_ANIMALS.items()],
        "summary": {
            "unread": sum(r.id not in read for r in reports),
            "verified": sum(r.status == "verified" for r in reports),
            "rejected": sum(r.status == "rejected" for r in reports),
            "pending": len([r for r in reports if r.status == "pending"]),
            "forwarded": len([r for r in reports if r.status == "forwarded"]),
            "closed": len([r for r in reports if r.status == "closed"]),
            "total": len(reports),
        },
    }


@router.get("/reports/notifications")
def report_notifications(db: Session = Depends(get_db), user: User = Depends(require_guard)):
    seen = select(ReportRead.report_id).where(ReportRead.user_id == user.id)
    reports = select(SightingReport).where(
        authority_scope(db, user, SightingReport), ~SightingReport.id.in_(seen), SightingReport.is_simulated.is_(False),
    )
    unread = db.scalar(select(func.count()).select_from(reports.subquery()))
    visible_alerts = select(Alert).where(authority_scope(db, user, Alert), Alert.is_simulated.is_(False))
    latest = db.scalar(visible_alerts.order_by(Alert.id.desc()).limit(1))
    seen_alerts = select(AlertRead.alert_id).where(AlertRead.user_id == user.id)
    alerts = visible_alerts.where(~Alert.id.in_(seen_alerts))
    unread_alerts = db.scalar(select(func.count()).select_from(alerts.subquery()))
    items = [
        {"kind": "report", "id": report.id, "title": report.title or report.reference_code, "created_at": iso(report.created_at)}
        for report in db.scalars(reports.order_by(SightingReport.created_at.desc(), SightingReport.id.desc()).limit(8))
    ]
    items.extend(
        {"kind": "alert", "id": alert.id, "incident_id": alert.incident_id,
         "title": REPORT_ANIMALS.get(alert.species, REPORT_ANIMALS["unidentified"])["name"],
         "created_at": iso(alert.created_at)}
        for alert in db.scalars(alerts.order_by(Alert.created_at.desc(), Alert.id.desc()).limit(8))
    )
    return {"unread": unread, "unread_alerts": unread_alerts,
            "items": sorted(items, key=lambda item: item["created_at"], reverse=True)[:8],
            "latest_alert": {"id": latest.id, "incident_id": latest.incident_id,
                             "summary": latest.public_summary} if latest else None}


@router.post("/alerts/{alert_id}/read")
def mark_alert_read(alert_id: int, db: Session = Depends(get_db), user: User = Depends(require_guard)):
    authority_record(db, user, Alert, alert_id, lock=True)
    if not db.get(AlertRead, (alert_id, user.id)):
        db.add(AlertRead(alert_id=alert_id, user_id=user.id))
    db.commit()
    return {"unread": False}


@router.post("/reports/{report_id}/read")
def mark_read(report_id: int, db: Session = Depends(get_db), user: User = Depends(require_guard)):
    authority_record(db, user, SightingReport, report_id, lock=True)
    if not db.get(ReportRead, (report_id, user.id)):
        db.add(ReportRead(report_id=report_id, user_id=user.id))
    db.commit()
    return {"unread": False}


@router.get("/reports/{report_id}")
def report_detail(report_id: int, db: Session = Depends(get_db), user: User = Depends(require_guard)):
    report = authority_record(db, user, SightingReport, report_id)
    return {"report": serialize_sighting(report)}


@router.get("/reports/{report_id}/evidence")
def report_evidence(report_id: int, db: Session = Depends(get_db), user: User = Depends(require_guard)):
    return evidence_response(authority_record(db, user, SightingReport, report_id).image_path)


@router.get("/reports/{report_id}/voice")
def report_voice(report_id: int, db: Session = Depends(get_db), user: User = Depends(require_guard)):
    report = authority_record(db, user, SightingReport, report_id)
    return evidence_response(report.audio_path, content_type=report.audio_content_type, missing="Voice recording unavailable.")


@router.get("/incidents/{incident_id}/evidence")
def incident_evidence(incident_id: int, db: Session = Depends(get_db), user: User = Depends(require_guard)):
    return evidence_response(authority_record(db, user, Incident, incident_id).image_path)


@router.post("/reports/{report_id}/retry")
def retry_analysis(report_id: int, db: Session = Depends(get_db), user: User = Depends(require_reviewer)):
    report = authority_record(db, user, SightingReport, report_id, lock=True)
    if report.analysis_status == "representative":
        raise HTTPException(409, "Representative photographs are excluded from report analysis.")
    if report.analysis_status == "no_photo" or not report.image_path:
        raise HTTPException(409, "Report has no photo to analyse.")
    if report.analysis_status in {"completed", "failed", "unavailable"}:
        report.analysis_status = "queued"
        report.analysis_finished_at = None
        report.analysis_results = None
        db.commit()
    return {"analysis_status": report.analysis_status}


@router.post("/reports/{report_id}/risk-preview")
def preview_report_risk(report_id: int, payload: ReportRiskPreview, db: Session = Depends(get_db),
                        user: User = Depends(require_reviewer)):
    report = authority_record(db, user, SightingReport, report_id)
    if report.status not in PENDING or report.incident:
        raise HTTPException(409, "This report already has a final review decision.")
    incident = report_incident_for_review(report, payload.confirmed_species)
    owned = report.citizen_id is not None
    manual = owned and incident.species not in SPECIES_ORDER
    risk = None if manual else score_report_incident(db, incident, get_settings(db), citizen_report=owned)
    return {"assessment_method": "manual" if manual else "automatic", "risk": risk,
            "can_override": owned and not manual and user.role == "admin"}


@router.patch("/reports/{report_id}")
def update_report(
    report_id: int, payload: SightingStatusUpdate, db: Session = Depends(get_db),
    user: User = Depends(require_reviewer),
) -> dict:
    report = authority_record(db, user, SightingReport, report_id, lock=True)
    changed = payload.status and review_report(
        db, report, payload.status, payload.note, payload.confirmed_species, user,
        citizen_note=payload.citizen_note, risk_level=payload.risk_level, risk_reason=payload.risk_reason,
    )
    if changed:
        db.commit()
    return {"report": serialize_sighting(report), "message": "Report reviewed." if changed else "Status already current."}
