"""Deliver opted-in lifecycle and nearby alert messages through Expo."""

import logging
from datetime import timedelta
from threading import Event
from uuid import uuid4

import httpx
from sqlalchemy import and_, case, delete, or_, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session, selectinload

from backend import config
from backend.database.session import SessionLocal
from backend.models.entities import Alert, Citizen, CitizenPushDelivery as Delivery, CitizenPushDevice as Device
from backend.models.entities import CitizenSession, Incident, Village, utcnow
from backend.services.proximity import (
    DELIVERY_WINDOW, MAX_AGE, claim_warning, public_incident_alerts, spatial_match, urgent_alerts, warning_data,
)
from backend.services.proximity_copy import normal_copy, urgent_copy
from backend.services.villages import village_center
from geospatial.mapping import haversine_km, valid_coordinates

logger = logging.getLogger(__name__)
BASE_URL = "https://exp.host/--/api/v2/push"
LEGACY_CHANNEL = "forest-guard-alerts"
REPORT_CHANNEL = "forest-guard-reports-v1"
NEARBY_CHANNEL = "forest-guard-nearby-v1"


def monitoring_point(citizen):
    village = citizen.alert_village
    if village and valid_coordinates(village.lat, village.lon):
        point = village_center(village, public=True)
        return point["lat"], point["lon"]
    if valid_coordinates(citizen.alert_lat, citizen.alert_lon):
        return citizen.alert_lat, citizen.alert_lon
    return None


def _in_range(citizen, alert):
    point = monitoring_point(citizen)
    return (point is not None and valid_coordinates(alert.public_lat, alert.public_lon)
            and haversine_km(*point, alert.public_lat, alert.public_lon) <= citizen.alert_radius_km)


def _subscribers(at):
    return (select(Device.id, Citizen).options(selectinload(Citizen.alert_village)).join(CitizenSession, CitizenSession.token_hash == Device.session_hash)
            .join(Citizen, Citizen.id == CitizenSession.citizen_id)
            .where(CitizenSession.expires_at > at, CitizenSession.auth_method == "email")
            .with_for_update(of=Device, read=True, key_share=True))


def _queue(db, device_ids, event_key, at, *, expires_at=None):
    rows = [{"device_id": device, "event_key": event_key, "notification_id": str(uuid4()), "next_at": at,
             "expires_at": expires_at or at + timedelta(hours=24), "attempts": 0} for device in device_ids]
    if rows:
        insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
        for offset in range(0, len(rows), 100):
            db.execute(insert(Delivery).values(rows[offset:offset + 100]).on_conflict_do_nothing())


def queue_report(db, citizen_id, report_id, event, at):
    if config.EXPO_PUSH_ENABLED:
        devices = db.execute(_subscribers(at).where(Citizen.id == citizen_id, Citizen.push_reports.is_(True)))
        _queue(db, [device for device, _ in devices], f"{report_id}:{event}", at)


def queue_proximity(db, alert, incident, now):
    if not config.EXPO_PUSH_ENABLED or not incident.is_public or incident.is_simulated or alert.is_simulated:
        return set()
    query = urgent_alerts(now).where(Alert.id == alert.id)
    if db.execute(query).first() is None:
        return set()

    # Treat a selected village as the monitored center, as for general nearby alerts.
    saved_lat = case((Village.id.is_not(None), Village.lat), else_=Citizen.alert_lat)
    saved_lon = case((Village.id.is_not(None), Village.lon), else_=Citizen.alert_lon)
    # The location expressions reference the village join, so attach the spatial test after both joins.
    matching = (query.join(Citizen, and_(Citizen.push_proximity.is_(True), Citizen.push_proximity_saved.is_(True)))
                .outerjoin(Village, Village.id == Citizen.alert_village_id)
                .where(saved_lat.between(-90, 90), saved_lon.between(-180, 180),
                       spatial_match(db, saved_lat, saved_lon)).with_only_columns(Citizen.id))
    devices = db.execute(_subscribers(now).where(Citizen.id.in_(matching))
                         .order_by(Citizen.id, Device.channel_version.desc(), Device.id))
    selected = {}
    for device_id, citizen in devices:
        selected.setdefault(citizen.id, device_id)
    claimed = {citizen_id for citizen_id in selected if claim_warning(db, citizen_id, incident)}
    _queue(db, [selected[citizen_id] for citizen_id in sorted(claimed)],
           f"urgent:{alert.id}:{incident.severity}", now,
           expires_at=min(now + DELIVERY_WINDOW, incident.created_at + MAX_AGE))
    return claimed


def queue_nearby(db, alert, incident):
    if (not config.EXPO_PUSH_ENABLED or not incident.verified or incident.is_simulated or alert.is_simulated
            or not valid_coordinates(alert.public_lat, alert.public_lon)):
        return
    now = utcnow()
    urgent_recipients = queue_proximity(db, alert, incident, now)
    devices = db.execute(_subscribers(now).where(Citizen.push_nearby.is_(True)))
    _queue(db, [device for device, citizen in devices if citizen.id not in urgent_recipients and _in_range(citizen, alert)],
           f"alert:{alert.id}", now)


def demo_enabled(citizen):
    return bool(config.APP_ENV == "development" and config.PROXIMITY_TEST_EMAIL
                and citizen.login_email == config.PROXIMITY_TEST_EMAIL and citizen.email_verified_at)


def queue_test(db, device, severity, request_id, now):
    event_key = f"test:{severity}:{request_id}"
    if db.get(Delivery, (device.id, event_key)) is not None:
        return True
    # One new test per device per minute.
    if db.scalar(select(Delivery.notification_id).where(
        Delivery.device_id == device.id, Delivery.event_key.like("test:%"),
        Delivery.expires_at > now + timedelta(minutes=4),
    ).limit(1)):
        return False
    _queue(db, [device.id], event_key, now, expires_at=now + timedelta(minutes=5))
    return True


def _push_content(db, citizen, device, delivery, now):
    event = delivery.event_key.split(":")
    namespace = event[0]
    language = device.language
    data = {"id": delivery.notification_id, "kind": "report"}
    channel = REPORT_CHANNEL
    if namespace == "alert":
        if not citizen.push_nearby:
            return None
        match = db.execute(public_incident_alerts().where(Alert.id == int(event[1]))).first()
        if not match or not _in_range(citizen, match[0]):
            return None
        channel = NEARBY_CHANNEL
        data["kind"] = "map"
    elif namespace == "urgent":
        if not citizen.push_proximity or not citizen.push_proximity_saved:
            return None
        village = citizen.alert_village
        point = (village.lat, village.lon) if village else (citizen.alert_lat, citizen.alert_lon)
        if not valid_coordinates(*point):
            return None
        match = db.execute(urgent_alerts(now).where(
            Alert.id == int(event[1]), Incident.severity == event[2], spatial_match(db, *point),
        )).first()
        if not match:
            return None
        data = warning_data(delivery.notification_id, *match, point, now)
    elif namespace == "test":
        if not demo_enabled(citizen) or not device.channel_version:
            return None
        data.update(kind="proximity", test=True, severity=event[1],
                    expires_at=delivery.expires_at.isoformat(timespec="milliseconds") + "Z")
    elif not citizen.push_reports:
        return None

    urgent = data["kind"] == "proximity"
    if urgent:
        title, body = urgent_copy(language, data)
        if namespace == "urgent":
            data["expires_at"] = delivery.expires_at.isoformat(timespec="milliseconds") + "Z"
        version = "v2" if device.channel_version >= 2 else "v1"
        channel = f"forest-guard-proximity-{data['severity']}-{version}"
    else:
        title, body = normal_copy(language, namespace == "alert")
    if not device.channel_version:
        channel = LEGACY_CHANNEL
        if urgent:
            # Prior app bundles recognize map and report types only.
            data["kind"] = "map"
    message = {"to": device.token, "title": title, "body": body, "channelId": channel,
               "ttl": min(3600, max(0, int((delivery.expires_at - now).total_seconds()))),
               "collapseId": delivery.notification_id, "tag": delivery.notification_id, "data": data}
    if urgent:
        message["priority"] = "high"
        if not device.channel_version:
            message["sound"] = "default"
    return message


def _retry(delivery, now):
    delivery.attempts += 1
    retry_at = now + timedelta(seconds=min(3600, 30 * 2 ** (delivery.attempts - 1)))
    deadline = delivery.expires_at + (timedelta(days=1) if delivery.ticket else timedelta())
    delivery.next_at = retry_at if delivery.attempts < 8 and retry_at < deadline else None


def _process(db, client, delivery, device, session, citizen, now):
    if session.expires_at <= now:
        delivery.next_at = None
        return
    message = _push_content(db, citizen, device, delivery, now) if not delivery.ticket else None
    if not delivery.ticket and not message:
        delivery.next_at = None
        return
    try:
        if delivery.ticket:
            response = client.post(f"{BASE_URL}/getReceipts", json={"ids": [delivery.ticket]})
            response.raise_for_status()
            result = response.json()["data"].get(delivery.ticket)
            if not result:
                _retry(delivery, now)
                return
        else:
            response = client.post(f"{BASE_URL}/send", json=message)
            response.raise_for_status()
            result = response.json()["data"]
    except httpx.HTTPStatusError as error:
        if error.response.status_code == 429 or error.response.status_code >= 500:
            _retry(delivery, now)
        else:
            logger.warning("Expo rejected a push request with HTTP %s", error.response.status_code)
            delivery.next_at = None
        return
    except (httpx.RequestError, KeyError, ValueError, TypeError, AttributeError):
        _retry(delivery, now)
        return

    if not isinstance(result, dict):
        _retry(delivery, now)
        return
    if result.get("status") == "ok":
        if delivery.ticket:
            delivery.next_at = None
        elif isinstance(result.get("id"), str):
            delivery.ticket = result["id"]
            delivery.attempts = 0
            delivery.next_at = now + timedelta(minutes=15)
        else:
            _retry(delivery, now)
        return

    details = result.get("details") or {}
    reason = details.get("error") if isinstance(details, dict) else None
    if reason == "DeviceNotRegistered":
        db.delete(device)
    elif reason == "MessageRateExceeded" or result.get("status") != "error":
        delivery.ticket = None
        _retry(delivery, now)
    else:
        logger.warning("Expo could not deliver a citizen push notification")
        delivery.next_at = None


def process_next(db: Session, client) -> bool:
    now = utcnow()
    if db.get_bind().dialect.name == "sqlite":
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")
    result = db.execute(select(Delivery, Device, CitizenSession, Citizen)
                        .join(Device, Device.id == Delivery.device_id)
                        .join(CitizenSession, CitizenSession.token_hash == Device.session_hash)
                        .join(Citizen, Citizen.id == CitizenSession.citizen_id)
                        .where(Delivery.next_at <= now, or_(
                            Delivery.expires_at > now,
                            and_(Delivery.ticket.is_not(None), Delivery.expires_at > now - timedelta(days=1)),
                        ))
                        .order_by(Delivery.next_at).limit(1)
                        .with_for_update(of=Device, skip_locked=True, key_share=True)).first()
    if result is None:
        return False
    _process(db, client, *result, now)
    return True


def run_worker(stop: Event):
    headers = {"Authorization": f"Bearer {config.EXPO_PUSH_ACCESS_TOKEN}"} if config.EXPO_PUSH_ACCESS_TOKEN else {}
    cleanup_at = utcnow()
    with httpx.Client(timeout=8, headers=headers) as client:
        while not stop.is_set():
            try:
                now = utcnow()
                if now >= cleanup_at:
                    with SessionLocal.begin() as db:
                        db.execute(delete(Delivery).where(Delivery.expires_at < now - timedelta(days=7)))
                        db.execute(delete(Device).where(Device.session_hash.in_(
                            select(CitizenSession.token_hash).where(CitizenSession.expires_at <= now))))
                    cleanup_at = now + timedelta(hours=1)
                with SessionLocal.begin() as db:
                    active = process_next(db, client)
                if not active:
                    stop.wait(3)
            except Exception:
                logger.exception("Citizen push processing failed")
                stop.wait(5)

