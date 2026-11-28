"""Device registration and consent for citizen remote notifications."""

from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, or_, select, text
from sqlalchemy.orm import Session

from backend import config
from backend.api.routes_citizen import _session
from backend.database.session import get_db
from backend.models.entities import Alert, Citizen, CitizenNotification, CitizenPushDelivery, CitizenPushDevice, CitizenSession, SightingReport, utcnow
from backend.services.citizen_push import demo_enabled, monitoring_point, queue_test
from backend.services.proximity import foreground_warnings, public_incident_alerts
from backend.services.incident_lifecycle import lock_record

router = APIRouter(prefix="/api/citizen/push", tags=["citizen push"])


class PushPreferences(BaseModel):
    reports: bool
    nearby: bool
    proximity: bool | None = None
    saved: bool | None = None
    foreground: bool | None = None


class Registration(BaseModel):
    installation: UUID
    channel_version: Literal[0, 1, 2] = 0
    language: Literal["en", "hi"] = "en"
    token: str = Field(max_length=200, pattern=r"^(ExpoPushToken|ExponentPushToken)\[[a-zA-Z0-9_-]+\]$")


class OpenEvent(BaseModel):
    id: UUID


class ForegroundLocation(BaseModel):
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    accuracy_m: float = Field(ge=0, allow_inf_nan=False)


class TestNotification(BaseModel):
    installation: UUID
    request_id: UUID
    severity: Literal["moderate", "high"]


def _lock_session(db, session):
    if db.get_bind().dialect.name == "sqlite" and not db.connection().connection.driver_connection.in_transaction:
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
    active = db.scalar(select(CitizenSession).where(CitizenSession.token_hash == session.token_hash,
                                                   CitizenSession.expires_at > utcnow())
                       .with_for_update().execution_options(populate_existing=True))
    if not active or active.auth_method != "email":
        raise HTTPException(403, "Sign in with your verified email to manage push notifications.")


@router.put("/preferences")
def save_preferences(payload: PushPreferences, session: CitizenSession = Depends(_session), db: Session = Depends(get_db)):
    _lock_session(db, session)
    citizen = lock_record(db, Citizen, session.citizen_id)
    if payload.nearby and monitoring_point(citizen) is None:
        raise HTTPException(400, "Save an alert location before enabling nearby push notifications.")
    if payload.saved and monitoring_point(citizen) is None:
        raise HTTPException(400, "Save an alert location before enabling saved-location monitoring.")
    citizen.push_reports, citizen.push_nearby = payload.reports, payload.nearby
    for field, column in (("proximity", "push_proximity"), ("saved", "push_proximity_saved"),
                          ("foreground", "push_proximity_foreground")):
        value = getattr(payload, field)
        if value is not None:
            setattr(citizen, column, value)
    db.commit()
    return {"reports": citizen.push_reports, "nearby": citizen.push_nearby, "proximity": citizen.push_proximity,
            "saved": citizen.push_proximity_saved, "foreground": citizen.push_proximity_foreground}


@router.put("/device")
def register_device(payload: Registration, session: CitizenSession = Depends(_session), db: Session = Depends(get_db)):
    if not config.EXPO_PUSH_ENABLED:
        raise HTTPException(503, "Remote notifications are unavailable on this server.")
    _lock_session(db, session)
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(71239411)"))
    installation = str(payload.installation)
    devices = db.scalars(select(CitizenPushDevice).where(or_(
        CitizenPushDevice.installation == installation, CitizenPushDevice.token == payload.token,
    )).order_by(CitizenPushDevice.id).with_for_update()).all()
    for device in devices:
        if (device.session_hash == session.token_hash and device.installation == installation
                and device.token == payload.token):
            device.channel_version, device.language = payload.channel_version, payload.language
            db.commit()
            return {"registered": True}
        db.delete(device)
    db.flush()
    db.add(CitizenPushDevice(id=str(uuid4()), installation=installation, token=payload.token,
                             session_hash=session.token_hash, channel_version=payload.channel_version, language=payload.language))
    db.commit()
    return {"registered": True}


@router.delete("/device/{installation}")
def unregister_device(installation: UUID, session: CitizenSession = Depends(_session), db: Session = Depends(get_db)):
    _lock_session(db, session)
    db.execute(delete(CitizenPushDevice).where(CitizenPushDevice.session_hash == session.token_hash,
                                              CitizenPushDevice.installation == str(installation)))
    db.commit()
    return {"removed": True}


@router.post("/open")
def open_event(payload: OpenEvent, session: CitizenSession = Depends(_session), db: Session = Depends(get_db)):
    result = db.execute(select(CitizenPushDelivery, CitizenPushDevice.channel_version).join(CitizenPushDevice).where(
        CitizenPushDevice.session_hash == session.token_hash,
        CitizenPushDelivery.notification_id == str(payload.id),
    )).first()
    if not result:
        raise HTTPException(404, "That notification is no longer available.")
    delivery, channel_version = result
    namespace, event, *_ = delivery.event_key.split(":")
    if namespace == "urgent":
        if not db.execute(public_incident_alerts().where(Alert.id == int(event))).first():
            raise HTTPException(404, "That wildlife warning is no longer active.")
        return {"screen": "warning" if channel_version else "map", "alert_id": int(event)}
    if namespace == "test":
        if not demo_enabled(session.citizen):
            raise HTTPException(404, "That notification is no longer available.")
        return {"screen": "test"}
    if namespace == "alert":
        return {"screen": "map", "alert_id": int(event)}
    reference = db.scalar(select(SightingReport.reference_code).join(CitizenNotification).where(
        CitizenNotification.report_id == int(namespace), CitizenNotification.event == event,
        CitizenNotification.citizen_id == session.citizen_id, SightingReport.citizen_id == session.citizen_id,
    ))
    if reference is None:
        raise HTTPException(404, "That notification is no longer available.")
    return {"screen": "report", "reference_code": reference}


@router.post("/foreground")
def check_foreground(payload: ForegroundLocation, session: CitizenSession = Depends(_session), db: Session = Depends(get_db)):
    _lock_session(db, session)
    citizen = session.citizen
    if not citizen.push_proximity or not citizen.push_proximity_foreground:
        return {"items": []}
    items = foreground_warnings(db, citizen.id, payload.lat, payload.lon, payload.accuracy_m, utcnow())
    db.commit()
    return {"items": items}


@router.get("/test")
def test_available(session: CitizenSession = Depends(_session)):
    return {"enabled": config.EXPO_PUSH_ENABLED and session.auth_method == "email" and demo_enabled(session.citizen)}


@router.post("/test", status_code=202)
def send_test(payload: TestNotification, session: CitizenSession = Depends(_session), db: Session = Depends(get_db)):
    if not config.EXPO_PUSH_ENABLED or not demo_enabled(session.citizen):
        raise HTTPException(404, "Test notifications are unavailable.")
    _lock_session(db, session)
    device = db.scalar(select(CitizenPushDevice).where(
        CitizenPushDevice.session_hash == session.token_hash,
        CitizenPushDevice.installation == str(payload.installation),
        CitizenPushDevice.channel_version > 0,
    ).with_for_update())
    if not device:
        raise HTTPException(404, "Enable notifications on this device first.")
    if not queue_test(db, device, payload.severity, str(payload.request_id), utcnow()):
        raise HTTPException(429, "Wait one minute before sending another test notification.")
    db.commit()
    return {"queued": True}
