from datetime import timedelta, timezone
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.api.deps import require_guard
from backend.api.routes_citizen import _normalize_phone, _profile, get_citizen
from backend.database.session import get_db
from backend.models import User, utcnow
from backend.models.entities import Citizen, WildlifeSos
from backend.services.geography import authority_record, authority_scope, jurisdiction_at, lock_routing
from backend.services.incident_lifecycle import lock_record
from backend.services.serializers import iso

router = APIRouter(prefix="/api", tags=["wildlife SOS"])
DUPLICATE_WINDOW = timedelta(seconds=30)


class SosSettings(BaseModel):
    enabled: bool
    phone: str | None = Field(default=None, max_length=40)


class SosSubmission(BaseModel):
    request_id: UUID
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    accuracy_m: float = Field(gt=0, le=10000, allow_inf_nan=False)
    acquired_at: AwareDatetime


class SosAction(BaseModel):
    action: Literal["acknowledge", "resolve"]
    note: str = Field(default="", max_length=2000)


@router.put("/citizen/sos/settings")
def save_settings(payload: SosSettings, citizen: Citizen = Depends(get_citizen), db: Session = Depends(get_db)):
    citizen = lock_record(db, Citizen, citizen.id)
    number = payload.phone if payload.phone is not None else citizen.contact_phone
    if payload.enabled:
        if not number:
            raise HTTPException(400, "Add a mobile number before enabling Wildlife SOS.")
        citizen.contact_phone = _normalize_phone(number.strip().removeprefix("+91").strip())
    citizen.wildlife_sos_enabled = payload.enabled
    db.commit()
    return _profile(citizen)


def receipt(record):
    return {"reference_code": record.reference_code, "submitted_at": iso(record.created_at)}


def request_identifier(citizen_id, request_id):
    return uuid5(NAMESPACE_URL, f"forestguardai:sos:{citizen_id}:{request_id}")


@router.get("/citizen/sos/receipts/{request_id}")
def sos_receipt(request_id: UUID, citizen: Citizen = Depends(get_citizen), db: Session = Depends(get_db)):
    record = db.get(WildlifeSos, str(request_identifier(citizen.id, request_id)))
    if not record:
        raise HTTPException(404, "No SOS receipt was found.")
    return receipt(record)


@router.post("/citizen/sos")
def submit_sos(payload: SosSubmission, citizen: Citizen = Depends(get_citizen), db: Session = Depends(get_db)):
    # Serializes retries and distinct taps on multiple devices for this account.
    citizen = lock_record(db, Citizen, citizen.id)
    identifier = request_identifier(citizen.id, payload.request_id)
    existing = db.get(WildlifeSos, str(identifier))
    if existing:
        return receipt(existing)

    if not citizen.wildlife_sos_enabled or not citizen.contact_phone:
        raise HTTPException(403, "Set up Wildlife SOS and add a mobile number first.")
    now = utcnow()
    acquired = payload.acquired_at.astimezone(timezone.utc).replace(tzinfo=None)
    if not now - timedelta(seconds=60) <= acquired <= now + timedelta(seconds=15):
        raise HTTPException(422, "Your location fix expired. Retry to get your current location.")

    recent = db.scalar(select(func.count()).select_from(WildlifeSos).where(
        WildlifeSos.citizen_id == citizen.id, WildlifeSos.created_at > now - DUPLICATE_WINDOW,
    ))
    if recent:
        raise HTTPException(429, "An SOS was received recently. Wait 30 seconds before sending another.")

    lock_routing(db, shared=True)
    jurisdiction_id = db.scalar(select(jurisdiction_at(db, payload.lat, payload.lon)))
    record = WildlifeSos(
        id=str(identifier), reference_code=f"SOS-{identifier.hex.upper()}",
        citizen_id=citizen.id, citizen_name=citizen.name, contact_phone=citizen.contact_phone,
        lat=payload.lat, lon=payload.lon, accuracy_m=payload.accuracy_m, acquired_at=acquired,
        created_at=now, jurisdiction_id=jurisdiction_id, status="pending",
    )
    db.add(record)
    db.commit()
    return receipt(record)


def serialize_sos(record):
    events = [{"event": "submitted", "at": iso(record.created_at), "officer": None, "note": None}]
    if record.acknowledged_at:
        events.append({"event": "acknowledged", "at": iso(record.acknowledged_at),
                       "officer": record.acknowledged_by, "note": record.acknowledgement_note})
    if record.resolved_at:
        events.append({"event": "resolved", "at": iso(record.resolved_at),
                       "officer": record.resolved_by, "note": record.resolution_note})
    return {
        **receipt(record), "id": record.id, "status": record.status,
        "citizen_name": record.citizen_name, "contact_phone": record.contact_phone,
        "lat": record.lat, "lon": record.lon, "accuracy_m": record.accuracy_m,
        "acquired_at": iso(record.acquired_at),
        "jurisdiction": record.jurisdiction.name if record.jurisdiction else None,
        "events": events,
    }


@router.get("/sos/count")
def sos_count(user: User = Depends(require_guard), db: Session = Depends(get_db)):
    scope = authority_scope(db, user, WildlifeSos)
    pending = select(WildlifeSos.id, WildlifeSos.created_at).where(scope, WildlifeSos.status == "pending")
    latest = db.execute(select(WildlifeSos.id, WildlifeSos.status).where(scope)
                        .order_by(WildlifeSos.created_at.desc(), WildlifeSos.id.desc()).limit(1)).first()
    return {"pending": db.scalar(select(func.count()).select_from(pending.subquery())),
            "latest": latest.id if latest else None, "latest_pending": bool(latest and latest.status == "pending")}


@router.get("/sos")
def list_sos(response: Response, offset: int = Query(0, ge=0),
             user: User = Depends(require_guard), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "private, no-store"
    rows = db.scalars(select(WildlifeSos).where(authority_scope(db, user, WildlifeSos))
                      .order_by((WildlifeSos.status == "pending").desc(),
                                (WildlifeSos.status == "acknowledged").desc(),
                                WildlifeSos.created_at.desc(), WildlifeSos.id.desc())
                      .offset(offset).limit(26)).all()
    return {"items": [{**receipt(row), "id": row.id, "status": row.status, "citizen_name": row.citizen_name}
                      for row in rows[:25]],
            "next_offset": offset + 25 if len(rows) > 25 else None}


@router.get("/sos/{identifier}")
def sos_detail(identifier: UUID, response: Response, user: User = Depends(require_guard), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "private, no-store"
    return serialize_sos(authority_record(db, user, WildlifeSos, str(identifier)))


@router.patch("/sos/{identifier}")
def update_sos(identifier: UUID, payload: SosAction, response: Response,
               user: User = Depends(require_guard), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "private, no-store"
    record = authority_record(db, user, WildlifeSos, str(identifier), lock=True)
    note = payload.note.strip() or None
    if note and "\x00" in note:
        raise HTTPException(400, "Remove invalid characters from the notes.")
    if payload.action == "acknowledge" and record.status == "pending":
        record.status = "acknowledged"
        record.acknowledged_by_id, record.acknowledged_by = user.id, user.name
        record.acknowledged_at, record.acknowledgement_note = utcnow(), note
    elif payload.action == "resolve" and record.status == "acknowledged":
        record.status = "resolved"
        record.resolved_by_id, record.resolved_by = user.id, user.name
        record.resolved_at, record.resolution_note = utcnow(), note
    else:
        raise HTTPException(409, "The SOS status has changed. Refresh and try again.")
    db.commit()
    return serialize_sos(record)
