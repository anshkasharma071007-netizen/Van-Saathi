from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import BytesIO
from uuid import uuid4

import av
import httpx
import numpy as np
from sqlalchemy import func, select

from backend import config
from backend.api.routes_citizen import _token_hash
from backend.database.session import SessionLocal
from backend.models import Alert, SightingReport, utcnow
from backend.models.entities import CitizenSession
from backend.services import media
from backend.services.serializers import iso
from test_geographical_workflow import citizen, jurisdiction, officer, photo, sign_in

REPORTS = "/api/citizen/reports"
RECEIPT = "/api/citizen/report-receipt"
SOS = "/api/citizen/sos"


def recording(container="mp4", seconds=1):
    codec, rate = ("aac", 16000) if container == "mp4" else ("libopus", 48000)
    buffer = BytesIO()
    with av.open(buffer, mode="w", format=container) as output:
        stream = output.add_stream(codec, rate=rate)
        stream.layout = "mono"
        for offset in range(0, seconds * rate, 1024):
            samples = np.zeros((1, min(1024, seconds * rate - offset)), dtype=np.int16)
            frame = av.AudioFrame.from_ndarray(samples, format="s16", layout="mono")
            frame.sample_rate = rate
            frame.pts = offset
            for packet in stream.encode(frame):
                output.mux(packet)
        for packet in stream.encode():
            output.mux(packet)
    return buffer.getvalue()


def report_fields():
    return {
        "title": "Voice wildlife report", "category": "sighting", "lat": "24.6", "lon": "79.7",
        "client_submission_id": str(uuid4()), "event_at": iso(utcnow() - timedelta(hours=2)),
        "location_acquired_at": iso(utcnow() - timedelta(hours=2, seconds=15)), "location_accuracy_m": "13.4",
    }


def test_voice_upload_failure_retry_receipt_and_scope(client, admin_headers, monkeypatch):
    monkeypatch.setattr(config, "CITIZEN_DEV_OTP_ENABLED", True)
    zone = jurisdiction(client, admin_headers, "Offline voice range", 79.6, 24.5, 79.8, 24.7)
    _, assigned = officer(client, admin_headers, "offline-voice-assigned@example.com", [zone])
    _, outside = officer(client, admin_headers, "offline-voice-outside@example.com", [])
    first_account = citizen(client, "9123456880", "Offline reporter", 24.6, 79.7)
    other_account = citizen(client, "9123456881", "Another offline reporter", 24.6, 79.7)
    fields = report_fields()
    receipt_key = {"client_submission_id": fields["client_submission_id"]}
    voice = recording()
    files = {"voice": ("observation.m4a", voice, "audio/mp4"), "image": ("sighting.jpg", photo(), "image/jpeg")}

    objects = {}
    fail_voice = True

    def private_storage(method, path, *, content=None, content_type=None):
        nonlocal fail_voice
        if path == "bucket/{bucket}":
            return httpx.Response(200, json={"public": False})
        key = path.partition("{bucket}/")[2]
        if method == "POST":
            if "/voice/" in key and fail_voice:
                fail_voice = False
                raise media.StorageUnavailable()
            if key in objects:
                raise media.StorageUnavailable()
            objects[key] = (content, content_type)
        if method == "GET":
            if key not in objects:
                raise FileNotFoundError()
            return httpx.Response(200, content=objects[key][0])
        return httpx.Response(200)

    monkeypatch.setattr(config, "MEDIA_STORAGE", "supabase")
    monkeypatch.setattr(media, "_request", private_storage)
    assert client.post(REPORTS, data=fields, files=files, headers=first_account).status_code == 503
    assert len(objects) == 1
    assert client.post(RECEIPT, data=receipt_key, headers=first_account).status_code == 404

    # Two retries can race after the first upload was interrupted.
    with ThreadPoolExecutor(max_workers=2) as executor:
        first, second = executor.map(lambda _: client.post(REPORTS, data=fields, files=files, headers=first_account), range(2))
    assert first.status_code == second.status_code == 201, (first.text, second.text)
    reference = first.json()["reference_code"]
    assert second.json()["reference_code"] == reference
    assert len(objects) == 2
    assert {value[1] for value in objects.values()} == {"image/jpeg", "audio/mp4"}
    # A committed submission whose response never reaches the phone has an owned receipt.
    assert client.post(RECEIPT, data=receipt_key, headers=first_account).json()["reference_code"] == reference
    assert client.post(RECEIPT, data=receipt_key, headers=other_account).status_code == 404
    assert client.post(REPORTS, data={**fields, "title": "Changed"}, files=files, headers=first_account).status_code == 409
    separate = client.post(REPORTS, data={**fields, "description": "Text observation"}, headers=other_account)
    assert separate.status_code == 201
    assert separate.json()["reference_code"] != reference

    with SessionLocal() as db:
        report = db.scalar(select(SightingReport).where(SightingReport.reference_code == reference))
        assert db.scalar(select(func.count()).select_from(SightingReport).where(
            SightingReport.citizen_id == report.citizen_id,
            SightingReport.client_submission_id == fields["client_submission_id"],
        )) == 1
        assert report.description == ""
        assert report.audio_path.startswith("supabase:community/voice/")
        report_id = report.id

    path = f"/api/reports/{report_id}"
    data = client.get(path, headers=assigned).json()["report"]
    assert data["event_at"] == fields["event_at"]
    assert data["location_acquired_at"] == fields["location_acquired_at"]
    assert data["location_accuracy_m"] == 13.4
    assert data["voice_url"] == path + "/voice"
    assert 950 <= data["voice_duration_ms"] <= 1100
    assert client.get(path + "/voice").status_code == 401
    assert client.get(path + "/voice", headers=outside).status_code == 404
    assert client.get(path + "/voice", headers=first_account).status_code == 401
    response = client.get(path + "/voice", headers=assigned)
    assert response.content == voice
    assert response.headers["content-type"] == "audio/mp4"
    assert response.headers["cache-control"] == "private, no-store"
    for lang in ("en", "hi"):
        pdf = client.get(path + "/pdf", params={"lang": lang}, headers=assigned)
        assert pdf.status_code == 200
        assert pdf.content.startswith(b"%PDF-")
        assert pdf.content.count(b"/Subtype /Image") == 3

    assert client.patch(path, json={"status": "rejected", "note": "Test review"}, headers=assigned).status_code == 200


def test_audio_validation_and_webm(client, monkeypatch):
    monkeypatch.setattr(config, "CITIZEN_DEV_OTP_ENABLED", True)
    headers = citizen(client, "9123456882", "Audio validation reporter", 24.6, 79.7)
    fields = report_fields()
    cases = [
        ("text/plain", b"not audio", 415),
        ("audio/mp4", photo(), 400),
        ("audio/mp4", recording()[:40], 400),
        ("audio/mp4", recording(seconds=62), 422),
        ("audio/webm", b"x" * (2 * 1024 * 1024 + 1), 413),
    ]
    for content_type, data, status in cases:
        response = client.post(REPORTS, headers=headers, data=fields, files={"voice": ("recording", data, content_type)})
        assert response.status_code == status, response.text
    assert client.post(RECEIPT, data={"client_submission_id": fields["client_submission_id"]}, headers=headers).status_code == 404
    webm = recording("webm")
    files = {"voice": ("recording.webm", webm, "audio/webm;codecs=opus")}
    saved = client.post(REPORTS, headers=headers, data=fields, files=files)
    assert saved.status_code == 201, saved.text
    assert client.post(REPORTS, headers=headers, data=fields, files=files).json() == saved.json()
    with SessionLocal() as db:
        path = db.scalar(select(SightingReport.audio_path).where(SightingReport.reference_code == saved.json()["reference_code"]))
        with media.local_evidence(path) as file, av.open(str(file)) as container:
            assert container.duration >= 950_000


def test_delayed_sos_uses_original_fix_and_locationless_sos_routes_centrally(client, admin_headers, monkeypatch):
    monkeypatch.setattr(config, "CITIZEN_DEV_OTP_ENABLED", True)
    zone = jurisdiction(client, admin_headers, "Offline SOS range", 76.9, 24.9, 77.1, 25.1)
    _, assigned = officer(client, admin_headers, "offline-sos-assigned@example.com", [zone], role="guard")
    _, headers = sign_in(client, "9123456883", "Delayed SOS sender")
    _, without_fix = sign_in(client, "9123456884", "No GPS SOS sender")
    for account in (headers, without_fix):
        assert client.put(SOS + "/settings", json={"enabled": True}, headers=account).status_code == 200
    activation = utcnow() - timedelta(minutes=11)
    fix = {
        "request_id": str(uuid4()), "event_at": iso(activation), "location_source": "recent",
        "acquired_at": iso(activation - timedelta(seconds=12)), "lat": 25, "lon": 77, "accuracy_m": 37,
        "callback_phone": "+919123456885",
    }
    with SessionLocal() as db:
        alerts = db.scalar(select(func.count()).select_from(Alert))
    result = client.post(SOS, json=fix, headers=headers)
    assert result.status_code == 200, result.text
    assert client.post(SOS, json=fix, headers=headers).json() == result.json()
    row = next(row for row in client.get("/api/sos", headers=assigned).json()["items"] if row["reference_code"] == result.json()["reference_code"])
    assert row["delayed"] and row["location_stale"]
    detail = client.get(f"/api/sos/{row['id']}", headers=assigned).json()
    assert (detail["lat"], detail["lon"], detail["accuracy_m"]) == (25, 77, 37)
    assert detail["event_at"] == fix["event_at"] < detail["submitted_at"]
    assert detail["acquired_at"] == fix["acquired_at"]
    assert detail["contact_phone"] == fix["callback_phone"]
    assert client.get(f"/api/sos/{row['id']}/pdf?lang=hi", headers=assigned).status_code == 200

    empty_fix = {"request_id": str(uuid4()), "event_at": fix["event_at"], "location_source": "unavailable"}
    received = client.post(SOS, json=empty_fix, headers=without_fix)
    assert received.status_code == 200, received.text
    row = next(row for row in client.get("/api/sos", headers=admin_headers).json()["items"] if row["reference_code"] == received.json()["reference_code"])
    path = f"/api/sos/{row['id']}"
    detail = client.get(path, headers=admin_headers).json()
    assert detail["lat"] is detail["lon"] is detail["acquired_at"] is detail["jurisdiction"] is None
    assert client.get(path, headers=assigned).status_code == 404
    assert client.get(path + "/pdf", headers=admin_headers).status_code == 200

    with SessionLocal.begin() as db:
        assert db.scalar(select(func.count()).select_from(Alert)) == alerts
        session = db.get(CitizenSession, _token_hash(headers["Authorization"].split()[-1]))
        session.expires_at = utcnow() - timedelta(seconds=1)
    assert client.post(SOS, json=fix, headers=headers).status_code == 401
