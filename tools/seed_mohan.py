"""Provision Mohan and seed the tracked Corbett demonstration batch in Supabase."""

import argparse
from collections import Counter
from datetime import timedelta
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
from random import Random
from secrets import token_urlsafe

from PIL import Image
from sqlalchemy import delete, literal_column, select
from sqlalchemy.exc import SQLAlchemyError

from backend import config
from backend.api.deps import hash_password
from backend.api.routes_jurisdictions import JurisdictionInput, add_jurisdiction, replace_assignments
from backend.database.session import SessionLocal, engine, validate_runtime_database
from backend.models import Alert, AlertEvent, Incident, SightingReport, User, utcnow
from backend.models.entities import Citizen, Jurisdiction, ReportRead
from backend.services import media
from backend.services.authority_demo import MOHAN_EMAIL, MOHAN_NAME
from backend.services.geography import jurisdiction_at, lock_routing, postgis, user_jurisdictions
from backend.services.incident_lifecycle import lifecycle_status, resolve_incident, review_report
from geospatial.species import species_meta

BATCH = "mohan-corbett-v1"
OFFICER = "Vikram Rawat"
BADGE = "MOHAN-CORBETT-RFO"
ROOT = Path(config.ROOT)
PASSWORD_FILE = ROOT / ".forest-guard-local" / "mohan-officer.password"
BOUNDARY = {"type": "Polygon", "coordinates": [[
    [79.075, 29.535], [79.095, 29.513], [79.127, 29.515], [79.155, 29.534],
    [79.144, 29.559], [79.119, 29.574], [79.087, 29.565], [79.075, 29.535],
]]}
SPECIES_COUNTS = {"elephant": 28, "tiger": 18, "leopard": 16, "wild_boar": 17, "deer": 13,
                  "sloth_bear": 5, "unidentified": 3}
CITIZEN_NAMES = (
    "Aditi Bisht", "Rohit Joshi", "Neha Bora", "Maya Pant", "Arjun Mehra",
    "Kiran Tiwari", "Vivek Negi", "Pooja Arya", "Anil Kandpal", "Rekha Bhandari",
    "Kavita Dhami", "Nitin Pathak", "Seema Rautela", "Deepak Kapri", "Usha Khati",
)
SIGHTINGS = {
    "elephant": ("A small herd crossed in single file.", "An adult and two calves moved into the trees.",
                 "Two elephants paused by the wet ground before moving on."),
    "tiger": ("A striped cat crossed the open ground and disappeared into cover.",
              "A large tiger was visible briefly from the road.", "A tiger stepped out of the sal trees, then turned back."),
    "leopard": ("A spotted cat slipped between rocks.", "A leopard paused briefly at the edge of the scrub.",
                "A leopard crossed in front of a stationary vehicle."),
    "wild_boar": ("Several boar rooted in soft ground.", "An adult boar and young crossed the verge.",
                  "Two boar ran out of the undergrowth."),
    "deer": ("A group of spotted deer grazed in the open.", "A chital stag crossed the clearing.",
             "Several chital moved together into the sal trees."),
    "sloth_bear": ("A shaggy bear turned over leaf litter.", "A bear with a pale muzzle crossed slowly.",
                   "A dark shaggy bear was briefly visible in the brush."),
    "unidentified": ("An animal moved through brush too quickly to identify.",
                     "A large shape crossed at dusk. Its markings were unclear.",
                     "Movement was visible at a distance, but the view was obstructed."),
}
ZONES = (
    ("Kosi river approach", 29.548, 79.100),
    ("southern forest edge", 29.525, 79.107),
    ("eastern foothills", 29.540, 79.138),
    ("northern sal woodland", 29.561, 79.117),
    ("western forest track", 29.550, 79.089),
    ("lower river terraces", 29.529, 79.121),
)
REJECTIONS = (
    "Officer checks found the location or time too imprecise to verify this sighting.",
    "Follow-up found the report repeated a previously reviewed observation.",
    "The reported animal could not be distinguished from livestock during follow-up.",
    "Patrol review found insufficient corroboration to verify the sighting.",
)
RESOLUTIONS = (
    "Patrol checked the route and found that the animal had moved back into cover.",
    "The team inspected the approach and found no further activity on a follow-up patrol.",
    "Patrol cleared the affected route after checking both approaches.",
    "Officers completed a daylight follow-up and found no continuing conflict.",
)


def target_fingerprint():
    url = engine.url
    return sha256(f"{url.username}@{url.host}:{url.port}/{url.database}".encode()).hexdigest()[:12]


def reference(number):
    return f"FG-MOHAN-V1-{number:03d}"


def fictional_email(number):
    return f"{BATCH}-{number:02d}@example.invalid"


def load_or_create_password():
    PASSWORD_FILE.parent.mkdir(exist_ok=True, mode=0o700)
    try:
        descriptor = os.open(PASSWORD_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        password = PASSWORD_FILE.read_text().strip()
        if not 24 <= len(password.encode()) <= 72:
            raise ValueError("The private Mohan password file must contain 24–72 bytes.")
        return password
    password = token_urlsafe(30)
    with os.fdopen(descriptor, "w") as handle:
        handle.write(password + "\n")
    return password


def provision(db):
    lock_routing(db)
    jurisdiction = db.scalar(select(Jurisdiction).where(Jurisdiction.name == MOHAN_NAME))
    if jurisdiction and (jurisdiction.is_demo or jurisdiction.boundary != BOUNDARY):
        raise ValueError("The existing Mohan jurisdiction has different coverage.")
    spatial = postgis(db)
    polygon = spatial.ST_SetSRID(spatial.ST_GeomFromGeoJSON(json.dumps(BOUNDARY)), 4326)
    overlaps = select(Jurisdiction.name).where(
        spatial.ST_Intersects(literal_column("jurisdictions.boundary_geom"), polygon))
    if jurisdiction:
        overlaps = overlaps.where(Jurisdiction.id != jurisdiction.id)
    if db.scalar(overlaps.limit(1)):
        raise ValueError("Mohan coverage intersects an existing jurisdiction.")
    new_jurisdiction = jurisdiction is None
    if new_jurisdiction:
        jurisdiction = add_jurisdiction(db, JurisdictionInput(name=MOHAN_NAME, boundary=BOUNDARY),
                                        reroute=False)
    officer = db.scalar(select(User).where(User.email == MOHAN_EMAIL))
    new_officer = officer is None
    if new_officer:
        officer = User(name=OFFICER, email=MOHAN_EMAIL, role="range_officer", badge_id=BADGE,
                       password_hash=hash_password(load_or_create_password()))
        db.add(officer)
        db.flush()
        replace_assignments(db, officer, {jurisdiction.id})
    elif (officer.badge_id != BADGE or officer.role != "range_officer"
          or [item.id for item in user_jurisdictions(db, officer)] != [jurisdiction.id]):
        raise ValueError("The existing Mohan officer email or assignments conflict with this provisioner.")
    return jurisdiction, officer, new_jurisdiction, new_officer


def evidence_path(animal):
    return f"demo/{BATCH}/{animal}.jpg"


def representative_evidence():
    evidence = {}
    unavailable = []
    for animal in SPECIES_COUNTS.keys() - {"unidentified"}:
        source = ROOT / "demo_data" / "wildlife_images" / species_meta(animal)["image"]
        try:
            with Image.open(source) as image:
                image.thumbnail((1050, 1050))
                output = BytesIO()
                image.convert("RGB").save(output, "JPEG", quality=80, optimize=True)
            path = evidence_path(animal)
            identifier = media.PREFIX + path
            try:
                with media.local_evidence(identifier) as stored:
                    if stored.read_bytes() != output.getvalue():
                        raise ValueError("A Mohan evidence object exists with unexpected content.")
            except FileNotFoundError:
                media.save(path, output.getvalue())
            evidence[animal] = identifier
        except (OSError, media.StorageUnavailable):
            unavailable.append(animal)
    return evidence, sorted(unavailable)


def existing_batch(db, jurisdiction_id):
    refs = [reference(i) for i in range(1, 101)]
    reports = db.scalars(select(SightingReport).where(SightingReport.reference_code.in_(refs))).all()
    citizens = db.scalars(select(Citizen).where(Citizen.email.in_(
        [fictional_email(i) for i in range(1, len(CITIZEN_NAMES) + 1)]))).all()
    citizen_ids = set()
    for citizen in citizens:
        if citizen.login_email is not None or citizen.phone is not None or citizen.location_label != MOHAN_NAME:
            raise ValueError("The demo citizen namespace contains an unexpected account.")
        citizen_ids.add(citizen.id)
    if len(citizens) != len({citizen.email for citizen in citizens}):
        raise ValueError("The demo citizen namespace contains duplicate email addresses.")
    if any(not report.is_simulated or report.citizen_id not in citizen_ids
           or report.jurisdiction_id != jurisdiction_id for report in reports):
        raise ValueError("The demo report namespace contains an unexpected record.")
    return {report.reference_code: report for report in reports}, {c.email: c for c in citizens}


def items(now):
    rng = Random(290545)
    animals = [animal for animal, count in SPECIES_COUNTS.items() for _ in range(count)]
    rng.shuffle(animals)
    outcomes = ["resolved"] * 62 + ["rejected"] * 8 + ["under_work"] * 18 + ["pending"] * 12
    older = outcomes[:88]
    rng.shuffle(older)
    outcomes[:88] = older
    photos = Counter()
    for index, (animal, status) in enumerate(zip(animals, outcomes), 1):
        area, lat, lon = rng.choice(ZONES)
        lat, lon = round(lat + rng.uniform(-.005, .005), 4), round(lon + rng.uniform(-.005, .005), 4)
        created = now - timedelta(hours=(101 - index) * 6.9 + rng.uniform(0, 6))
        reviewed = created + timedelta(hours=rng.uniform(1, 5))
        resolved = min(reviewed + timedelta(hours=rng.uniform(10, 58)), now)
        photo = animal != "unidentified" and photos[animal] < 4 and (index > 65 or index % 7 == 0)
        photos[animal] += int(photo)
        observation = rng.choice(SIGHTINGS[animal])
        conflict = animal in {"elephant", "wild_boar", "leopard", "tiger"} and rng.random() < .35
        scene = rng.choice(("early morning", "late afternoon", "at dusk", "during daylight"))
        title = f"{species_meta(animal)['name']} near {area}"
        description = f"{observation} Observed {scene} near the {area}. "
        description += ("The animal interrupted use of the route before moving away." if conflict
                        else "The observer stayed back and the animal moved on.")
        yield index, animal, status, lat, lon, area, created, reviewed, resolved, photo, conflict, title, description


def seed_reports(db, jurisdiction, officer, evidence):
    reports, citizens = existing_batch(db, jurisdiction.id)
    new_citizens = 0
    owners = []
    for index, name in enumerate(CITIZEN_NAMES, 1):
        email = fictional_email(index)
        citizen = citizens.get(email)
        if citizen is None:
            citizen = Citizen(name=name, email=email, location_label=MOHAN_NAME)
            db.add(citizen)
            new_citizens += 1
        owners.append(citizen)
    db.flush()

    new_reports = []
    for index, animal, status, lat, lon, area, created, reviewed, resolved, photo, conflict, title, description in items(utcnow()):
        path = evidence.get(animal) if photo else None
        ref = reference(index)
        if ref in reports:
            report = reports[ref]
            if path and not report.image_path:
                report.image_path = path
                report.analysis_status = "representative"
                if report.incident:
                    report.incident.image_path = path
            continue
        citizen = owners[(index * 7) % len(owners)]
        report = SightingReport(
            reference_code=ref, citizen_id=citizen.id, reporter_name=citizen.name,
            jurisdiction_id=jurisdiction.id, title=title, species=animal, description=description,
            lat=lat, lon=lon, location_label=f"{area}, Mohan demonstration area",
            category="conflict" if conflict else "sighting", status="pending", created_at=created,
            is_simulated=True, image_path=path, analysis_status="representative" if path else "no_photo",
        )
        db.add(report)
        reports[ref] = report
        new_reports.append((report, index, status, reviewed, resolved))
    db.flush()
    # Check every coordinate with the same PostGIS router that handles citizen submissions.
    routed = db.scalars(select(SightingReport.id).where(
        SightingReport.id.in_([report.id for report in reports.values()]),
        jurisdiction_at(db, SightingReport.lat, SightingReport.lon) == jurisdiction.id)).all()
    if len(routed) != len(reports):
        raise ValueError("One or more demo coordinates do not route to Mohan.")

    for report, index, status, reviewed, resolved in new_reports:
        if status == "pending":
            continue
        if status == "rejected":
            review_report(db, report, "rejected", REJECTIONS[index % len(REJECTIONS)], None, officer, at=reviewed)
            continue
        manual = ({"risk_level": "moderate", "risk_reason": "Unclear identification near a shared access route."}
                  if report.species == "unidentified" else {})
        review_report(db, report, "verified", "Simulated review: location and account checked against the patrol log.",
                      None, officer, at=reviewed, **manual)
        report.incident.image_path = report.image_path
        if status == "resolved":
            resolve_incident(db, report.incident, officer, RESOLUTIONS[index % len(RESOLUTIONS)], at=resolved)
        if index % 20 == 0:
            print(f"Processed through report {index}/100", flush=True)

    db.flush()
    report_ids = [report.id for report in reports.values()]
    incident_statuses = dict(db.execute(select(Incident.report_id, Incident.status)
                                        .where(Incident.report_id.in_(report_ids))).all())
    statuses = Counter(lifecycle_status(report, incident_statuses.get(report.id)) for report in reports.values())
    return {"created_reports": len(new_reports), "created_citizens": new_citizens, "status": dict(statuses),
            "species": dict(Counter(report.species for report in reports.values())),
            "reports_with_photos": sum(bool(report.image_path) for report in reports.values())}


def cleanup_database(db, jurisdiction):
    reports, citizens = existing_batch(db, jurisdiction.id if jurisdiction else None)
    report_ids = [report.id for report in reports.values()]
    incident_ids = select(Incident.id).where(Incident.report_id.in_(report_ids))
    alert_ids = select(Alert.id).where(Alert.incident_id.in_(incident_ids))
    db.execute(delete(AlertEvent).where(AlertEvent.alert_id.in_(alert_ids)))
    db.execute(delete(Alert).where(Alert.incident_id.in_(incident_ids)))
    db.execute(delete(Incident).where(Incident.report_id.in_(report_ids)))
    db.execute(delete(ReportRead).where(ReportRead.report_id.in_(report_ids)))
    db.execute(delete(SightingReport).where(SightingReport.id.in_(report_ids)))
    remaining_owners = select(SightingReport.citizen_id).where(SightingReport.citizen_id == Citizen.id).exists()
    removed = db.execute(delete(Citizen).where(Citizen.id.in_([c.id for c in citizens.values()]),
                                                ~remaining_owners)).rowcount
    return {"removed_reports": len(report_ids), "removed_citizens": removed}


def cleanup_storage(db):
    lock_routing(db)
    if config.MEDIA_STORAGE != "supabase":
        return
    for animal in SPECIES_COUNTS.keys() - {"unidentified"}:
        path = media.PREFIX + evidence_path(animal)
        referenced = db.scalar(select(SightingReport.id).where(SightingReport.image_path == path).limit(1))
        referenced = referenced or db.scalar(select(Incident.id).where(Incident.image_path == path).limit(1))
        if not referenced:
            media.delete_evidence(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["target", "seed", "cleanup"])
    parser.add_argument("--confirm-target", help="Fingerprint printed by the target action")
    parser.add_argument("--skip-evidence", action="store_true")
    args = parser.parse_args()
    if config.DB_MODE != "cloud" or config.DEMO_MODE or os.getenv("SEED_ON_START", "false").lower() != "false":
        parser.error("Select the cloud profile with DEMO_MODE=false and SEED_ON_START=false.")
    fingerprint = target_fingerprint()
    if args.action == "target":
        with SessionLocal() as db:
            validate_runtime_database(db)
        print(f"Verified Supabase target: {fingerprint}")
        return
    if args.confirm_target != fingerprint:
        parser.error("Run target first and supply its fingerprint with --confirm-target.")
    if config.MEDIA_STORAGE == "supabase":
        project = engine.url.username.split(".", 1)[1]
        if config.SUPABASE_STORAGE_URL != f"https://{project}.supabase.co":
            parser.error("Storage and database must use the same Supabase project.")
    try:
        with SessionLocal.begin() as db:
            validate_runtime_database(db)
            lock_routing(db)
            if args.action == "seed":
                jurisdiction, officer, new_range, new_officer = provision(db)
                existing_batch(db, jurisdiction.id)
                evidence, unavailable = {}, []
                if not args.skip_evidence:
                    if config.MEDIA_STORAGE == "supabase":
                        evidence, unavailable = representative_evidence()
                    else:
                        unavailable = list(SPECIES_COUNTS.keys() - {"unidentified"})
                summary = seed_reports(db, jurisdiction, officer, evidence)
                summary.update(jurisdiction_id=jurisdiction.id, officer_id=officer.id,
                               created_jurisdiction=new_range, created_officer=new_officer,
                               photo_objects=len(evidence), unavailable_photos=unavailable)
            else:
                jurisdiction = db.scalar(select(Jurisdiction).where(Jurisdiction.name == MOHAN_NAME))
                summary = cleanup_database(db, jurisdiction)
        if args.action == "cleanup" and not args.skip_evidence:
            with SessionLocal.begin() as db:
                cleanup_storage(db)
    except SQLAlchemyError:
        raise SystemExit("Cloud database operation failed. Check connectivity and runtime grants before retrying.") from None
    except (ValueError, RuntimeError, media.StorageUnavailable) as error:
        raise SystemExit(str(error)) from None
    print(json.dumps(summary, indent=2))
    if args.action == "seed":
        print(f"Officer: {MOHAN_EMAIL} | local password file: {PASSWORD_FILE}")


if __name__ == "__main__":
    main()
