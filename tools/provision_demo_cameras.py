"""Provision two labelled monitoring stations in each existing cloud demo area."""

import json

from sqlalchemy import literal_column, select

from backend import config
from backend.database.session import SessionLocal, validate_runtime_database
from backend.models import Camera
from backend.models.entities import DEMO_CAMERA_PREFIX, Jurisdiction
from backend.services.authority_demo import GREATER_NOIDA_NAME, MOHAN_NAME
from backend.services.geography import jurisdiction_at, lock_routing, postgis

AREAS = (
    (GREATER_NOIDA_NAME, "Greater Noida", "GN"),
    (MOHAN_NAME, "Mohan – Corbett Range", "MOHAN"),
)


def provision(db):
    lock_routing(db)
    spatial = postgis(db)
    polygon = literal_column("jurisdictions.boundary_geom")
    summary = []
    for jurisdiction_name, label, slug in AREAS:
        area = db.scalar(select(Jurisdiction).where(
            Jurisdiction.name == jurisdiction_name, Jurisdiction.is_demo.is_(False),
        ))
        if area is None:
            raise ValueError(f"Required jurisdiction is missing: {jurisdiction_name}.")
        codes = [f"{DEMO_CAMERA_PREFIX}{slug}-{number}" for number in (1, 2)]
        existing = {station.code: station for station in db.scalars(select(Camera).where(Camera.code.in_(codes)))}
        used = {(station.lat, station.lon) for station in existing.values()}
        if len(used) != len(existing):
            raise ValueError(f"{label} demonstration stations share the same coordinates.")

        def routes_here(lat, lon):
            return db.scalar(select(jurisdiction_at(db, lat, lon))) == area.id

        for number, code in enumerate(codes, start=1):
            station = existing.get(code)
            name = f"{label} demonstration station {number}"
            if station and (station.name != name or not routes_here(station.lat, station.lon)):
                raise ValueError(f"Existing station {code} has a conflicting name or location.")

        created = 0
        if len(existing) < len(codes):
            # The fixed seed makes selection reproducible. PostGIS supplies
            # interior points and the normal routing rule resolves any overlap.
            points = db.scalar(select(spatial.ST_AsGeoJSON(spatial.ST_GeneratePoints(polygon, 32, 1742), 15))
                               .select_from(Jurisdiction)
                               .where(Jurisdiction.id == area.id, spatial.ST_IsValid(polygon),
                                      ~spatial.ST_IsEmpty(polygon)))
            if not points:
                raise ValueError(f"{label} has no valid PostGIS coverage.")
            coordinates = iter(json.loads(points)["coordinates"])
            for number, code in enumerate(codes, start=1):
                if code in existing:
                    continue
                point = next(((lat, lon) for lon, lat in coordinates
                              if (lat, lon) not in used and routes_here(lat, lon)), None)
                if point is None:
                    raise ValueError(f"Could not find two distinct points routed to {label}.")
                lat, lon = point
                used.add(point)
                db.add(Camera(code=code, name=f"{label} demonstration station {number}",
                              zone=jurisdiction_name, lat=lat, lon=lon, status="offline"))
                created += 1
        summary.append((label, created))
    return summary


def main():
    if config.DB_MODE != "cloud":
        raise SystemExit("Select the existing cloud profile with FOREST_GUARD_DB_MODE=cloud.")
    try:
        with SessionLocal.begin() as db:
            validate_runtime_database(db)
            summary = provision(db)
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    for label, created in summary:
        print(f"{label}: {created} created, {2 - created} already present")


if __name__ == "__main__":
    main()
