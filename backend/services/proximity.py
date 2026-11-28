"""Eligibility and citizen-level deduplication for verified proximity warnings."""

from datetime import timedelta
from uuid import uuid4

from sqlalchemy import case, func, literal_column, or_, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from backend import config
from backend.models import Alert, Incident, SightingReport
from backend.models.entities import CitizenProximityWarning
from backend.services.geography import geographic_point, postgis
from geospatial.mapping import haversine_km, valid_coordinates

ACTIVE_ALERT_STATES = ("active", "acknowledged", "responding")
RANK = {"moderate": 1, "high": 2}
MAX_AGE = timedelta(hours=24)
DELIVERY_WINDOW = timedelta(minutes=10)
MAX_GPS_ACCURACY_M = 200
VILLAGE_UNCERTAINTY_M = 1000


def radius_km(severity):
    return {
        "moderate": config.PROXIMITY_MODERATE_RADIUS_KM,
        "high": config.PROXIMITY_HIGH_RADIUS_KM,
    }.get(severity, 0)


def public_incident_alerts():
    return (select(Alert, Incident).join(Incident, Alert.incident_id == Incident.id)
            .outerjoin(SightingReport, SightingReport.id == Incident.report_id)
            .where(Alert.status.in_(ACTIVE_ALERT_STATES), Alert.is_simulated.is_(False),
                   Incident.status == "verified", Incident.verified.is_(True), Incident.is_public.is_(True),
                   Incident.is_simulated.is_(False),
                   or_(Incident.report_id.is_(None),
                       (SightingReport.status == "verified") & SightingReport.is_simulated.is_(False))))


def urgent_alerts(now):
    return public_incident_alerts().where(
        Incident.severity.in_(tuple(RANK)), Alert.severity == Incident.severity,
        Incident.created_at > now - MAX_AGE, Incident.created_at <= now,
        Incident.lat.between(-90, 90), Incident.lon.between(-180, 180),
    )


def spatial_match(db, lat, lon, accuracy_m=0):
    """Use private sighting geometry for matching only, with a village-location margin."""
    radius_m = case((Incident.severity == "high", radius_km("high") * 1000),
                    else_=radius_km("moderate") * 1000)
    village_margin = case((Incident.village_id.is_not(None), VILLAGE_UNCERTAINTY_M), else_=0)
    available_m = radius_m - accuracy_m - village_margin
    if db.get_bind().dialect.name == "postgresql":
        spatial = postgis(db)
        within = spatial.ST_DWithin(
            spatial.geography(literal_column("incidents.incident_point")),
            geographic_point(spatial, lat, lon), func.greatest(0, available_m),
        )
    else:
        within = func.fg_distance_m(Incident.lat, Incident.lon, lat, lon) <= available_m
    return (available_m >= 0) & within


def claim_warning(db, citizen_id, incident):
    model = CitizenProximityWarning
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    rank = RANK[incident.severity]
    statement = insert(model).values(citizen_id=citizen_id, incident_id=incident.id, severity_rank=rank)
    return db.scalar(statement.on_conflict_do_update(
        index_elements=[model.citizen_id, model.incident_id],
        set_={"severity_rank": rank}, where=model.severity_rank < rank,
    ).returning(model.incident_id)) is not None


def foreground_warnings(db, citizen_id, lat, lon, accuracy_m, now):
    if accuracy_m > MAX_GPS_ACCURACY_M:
        return []
    model = CitizenProximityWarning
    rank = case((Incident.severity == "high", RANK["high"]), else_=RANK["moderate"])
    covered = select(model.incident_id).where(
        model.citizen_id == citizen_id, model.incident_id == Incident.id, model.severity_rank >= rank,
    ).exists()
    matches = db.execute(urgent_alerts(now).where(
        spatial_match(db, lat, lon, accuracy_m), ~covered,
    ).order_by(rank.desc(), Incident.created_at.desc(), Incident.id).limit(5)).all()
    return [warning_data(str(uuid4()), alert, incident, (lat, lon), now)
            for alert, incident in matches if claim_warning(db, citizen_id, incident)]


def warning_data(notification_id, alert, incident, point, now):
    expires = min(now + DELIVERY_WINDOW, incident.created_at + MAX_AGE)
    data = {"id": notification_id, "kind": "proximity", "alert_id": alert.id,
            "incident_id": incident.id, "severity": incident.severity, "species": incident.species,
            "expires_at": expires.isoformat(timespec="milliseconds") + "Z"}
    # The public GPS grid can be several kilometres from the original report.
    if (point is not None and incident.village_id is not None
            and valid_coordinates(alert.public_lat, alert.public_lon)):
        data["distance_km"] = round(haversine_km(*point, alert.public_lat, alert.public_lon))
    return data
