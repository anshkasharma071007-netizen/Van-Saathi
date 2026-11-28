from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import func, select

from backend import config
from backend.api.routes_citizen import _token_hash
from backend.database.session import SessionLocal
from backend.models import Alert, Incident, SightingReport, utcnow
from backend.models.entities import CitizenSession, WildlifeSos
from backend.services.serializers import iso
from test_geographical_workflow import citizen, jurisdiction, officer, photo, sign_in, submit


def test_sos_routing_retry_and_authority_audit(client, admin_headers, monkeypatch):
    monkeypatch.setattr(config, "CITIZEN_DEV_OTP_ENABLED", True)
    zone = jurisdiction(client, admin_headers, "SOS workflow range", 77.1, 27.1, 77.3, 27.3, priority=12)
    adjacent = jurisdiction(client, admin_headers, "SOS adjacent range", 77.3, 27.1, 77.5, 27.3, priority=15)
    officer_id, assigned = officer(client, admin_headers, "sos-assigned@example.com", [zone], role="guard")
    _, outside = officer(client, admin_headers, "sos-outside@example.com", [adjacent])
    profile, citizen_headers = sign_in(client, "9123456861", "SOS workflow citizen")
    assert profile["location"] is None  # SOS does not depend on the usual report's saved address.

    path = "/api/citizen/sos"
    fix = {"request_id": str(uuid4()), "lat": 27.2, "lon": 77.3, "accuracy_m": 12.5,
           "acquired_at": iso(utcnow())}
    receipt_path = f"{path}/receipts/{fix['request_id']}"
    assert client.post(path, json=fix).status_code == 401
    assert client.get(receipt_path, headers=citizen_headers).status_code == 404
    assert client.post(path, json=fix, headers=citizen_headers).status_code == 403
    setup = path + "/settings"
    assert client.put(setup, headers=citizen_headers, json={"enabled": True, "phone": "invalid"}).status_code == 400
    profile = client.put(setup, headers=citizen_headers, json={"enabled": True, "phone": " 9123456871 "}).json()
    assert profile["wildlife_sos_enabled"] is True
    assert profile["phone"] == "+919123456871"
    assert client.post(path, json={**fix, "lat": 91}, headers=citizen_headers).status_code == 422
    assert client.post(path, json={**fix, "acquired_at": iso(utcnow() - timedelta(minutes=5))},
                       headers=citizen_headers).status_code == 422
    assert client.post(path, json={"request_id": fix["request_id"]}, headers=citizen_headers).status_code == 422

    def counts():
        with SessionLocal() as db:
            return tuple(db.scalar(select(func.count()).select_from(model)) for model in (Alert, Incident, SightingReport))

    previous_count = counts()
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(lambda _: client.post(path, json=fix, headers=citizen_headers), range(2))
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert set(first.json()) == {"reference_code", "submitted_at"}
    assert client.get(receipt_path, headers=citizen_headers).json() == first.json()
    assert client.post(path, json={**fix, "request_id": str(uuid4())}, headers=citizen_headers).status_code == 429
    assert counts() == previous_count
    assert client.get("/api/sos/count", headers=assigned).json()["pending"] == 1
    assert client.get("/api/sos/count", headers=outside).json()["pending"] == 0
    assert client.get("/api/sos", headers=outside).json()["items"] == []
    row = client.get("/api/sos", headers=assigned).json()["items"][0]
    assert row["reference_code"] == first.json()["reference_code"]
    detail_path = f"/api/sos/{row['id']}"
    detail = client.get(detail_path, headers=assigned).json()
    assert detail["jurisdiction"] == "SOS workflow range"  # PostGIS covers the boundary and honors priority.
    assert detail["citizen_name"] == "SOS workflow citizen"
    assert detail["contact_phone"] == "+919123456871"
    assert (detail["lat"], detail["lon"], detail["accuracy_m"], detail["acquired_at"]) == (
        fix["lat"], fix["lon"], fix["accuracy_m"], fix["acquired_at"],
    )
    for suffix in ("", "/pdf"):
        assert client.get(detail_path + suffix, headers=outside).status_code == 404
        assert client.get(detail_path + suffix, headers=citizen_headers).status_code == 401
    assert client.patch(detail_path, headers=outside, json={"action": "acknowledge"}).status_code == 404
    assert client.patch(detail_path, headers=assigned, json={"action": "resolve"}).status_code == 409
    acknowledgement = client.patch(detail_path, headers=assigned,
                                   json={"action": "acknowledge", "note": "Calling the citizen"})
    assert acknowledgement.json()["status"] == "acknowledged"
    assert client.get("/api/sos/count", headers=assigned).json()["pending"] == 0
    resolution = client.patch(detail_path, headers=assigned,
                              json={"action": "resolve", "note": "Team checked the area"})
    assert resolution.json()["status"] == "resolved"
    assert [event["event"] for event in resolution.json()["events"]] == ["submitted", "acknowledged", "resolved"]
    assert resolution.json()["events"][-1]["note"] == "Team checked the area"
    assert client.patch(detail_path, headers=assigned, json={"action": "resolve"}).status_code == 409
    with SessionLocal() as db:
        record = db.get(WildlifeSos, row["id"])
        assert record.acknowledged_by_id == record.resolved_by_id == officer_id

    response = client.get(detail_path + "/pdf?lang=hi", headers=assigned)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert response.content.startswith(b"%PDF-")

    _, rural = sign_in(client, "9123456862", "Outside SOS workflow citizen")
    assert client.get(receipt_path, headers=rural).status_code == 404
    assert client.put(setup, headers=rural, json={"enabled": True}).status_code == 200
    off_route = client.post(path, headers=rural, json={**fix, "request_id": str(uuid4()), "lat": 13.165, "lon": 72.52})
    assert off_route.status_code == 200, off_route.text
    item = next(item for item in client.get("/api/sos", headers=admin_headers).json()["items"]
                if item["reference_code"] == off_route.json()["reference_code"])
    assert client.get(f"/api/sos/{item['id']}", headers=admin_headers).json()["jurisdiction"] is None
    assert client.get(f"/api/sos/{item['id']}", headers=assigned).status_code == 404

    with SessionLocal.begin() as db:
        session = db.get(CitizenSession, _token_hash(citizen_headers["Authorization"].split()[-1]))
        session.expires_at = utcnow() - timedelta(seconds=1)
    assert client.post(path, json=fix, headers=citizen_headers).status_code == 401


def test_report_pdf_evidence_language_and_scope(client, admin_headers, monkeypatch):
    monkeypatch.setattr(config, "CITIZEN_DEV_OTP_ENABLED", True)
    zone = jurisdiction(client, admin_headers, "PDF workflow range", 75.1, 26.1, 75.3, 26.3)
    _, assigned = officer(client, admin_headers, "pdf-assigned@example.com", [zone])
    _, outside = officer(client, admin_headers, "pdf-outside@example.com", [])
    reporter = citizen(client, "9123456863", "कृष्ण शर्मा", 26.2, 75.2)

    for has_photo in (True, False):
        saved = submit(client, reporter, 26.2, 75.2, image=photo() if has_photo else None)
        assert saved.status_code == 201, saved.text
        reference = saved.json()["reference_code"]
        with SessionLocal.begin() as db:
            report = db.scalar(select(SightingReport).where(SightingReport.reference_code == reference))
            report_id = report.id
            report.description = "वन क्षेत्र में वन्यजीव देखा गया। " * 500
            if has_photo:
                report.is_simulated = True
                report.analysis_status = "representative"

        if not has_photo:
            reviewed = client.patch(f"/api/reports/{report_id}", headers=assigned,
                                    json={"status": "verified", "note": "Field verification complete"})
            assert reviewed.status_code == 200, reviewed.text

        path = f"/api/reports/{report_id}/pdf"
        assert client.get(path, headers=outside).status_code == 404
        assert client.get(path).status_code == 401
        for lang in ("en", "hi"):
            pdf = client.get(path, params={"lang": lang}, headers=assigned)
            assert pdf.status_code == 200, pdf.text
            assert pdf.headers["content-type"] == "application/pdf"
            assert f"{reference}.pdf" in pdf.headers["content-disposition"]
            assert pdf.content.startswith(b"%PDF-")
            assert b"/Count 1\n" not in pdf.content
            # The branded header has an alpha mask. The submitted JPEG adds a separate image object.
            assert pdf.content.count(b"/Subtype /Image") == (3 if has_photo else 2)
