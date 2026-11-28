from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select

from backend import config
from backend.database.session import SessionLocal
from backend.models.entities import Alert, Citizen, CitizenProximityWarning, CitizenPushDelivery, CitizenPushDevice
from backend.models.entities import Incident, SightingReport, utcnow
from backend.services import citizen_push
from test_citizen_services import BASE, POINT, mailbox, sign_in, submit


@pytest.fixture(autouse=True)
def isolate_otp_limits(mailbox, monkeypatch):
    monkeypatch.setattr(config, "CITIZEN_OTP_SECRET", f"isolated-proximity-test-{uuid4()}")


def preferences(client, headers, **options):
    response = client.put(f"{BASE}/push/preferences", headers=headers, json={"reports": False, "nearby": False, **options})
    assert response.status_code == 200, response.text
    return response.json()


def register(client, headers, version=1, language="en"):
    installation = str(uuid4())
    response = client.put(f"{BASE}/push/device", headers=headers, json={
        "installation": installation, "token": f"ExpoPushToken[{installation}]",
        "channel_version": version, "language": language,
    })
    assert response.status_code == 200, response.text
    return installation


def at(km):
    return {**POINT, "lat": POINT["lat"] + km / 111}


def check(client, headers, km, accuracy=10):
    response = client.post(f"{BASE}/push/foreground", headers=headers, json={**at(km), "accuracy_m": accuracy})
    assert response.status_code == 200, response.text
    return response.json()["items"]


def approve(client, admin, report, severity):
    response = client.patch(f"/api/reports/{report}", headers=admin, json={
        "status": "verified", "risk_level": severity, "risk_reason": "Authority fixture assessment",
    })
    assert response.status_code == 200, response.text
    with SessionLocal() as db:
        incident_id = response.json()["report"]["incident_id"]
        return incident_id, db.scalar(select(Alert.id).where(Alert.incident_id == incident_id))


def queued_for(db, alert_id):
    return db.execute(select(CitizenPushDelivery, CitizenPushDevice).join(CitizenPushDevice)
                      .where(CitizenPushDelivery.event_key.in_(
                          (f"alert:{alert_id}", f"urgent:{alert_id}:moderate", f"urgent:{alert_id}:high")
                      ))).all()


def test_saved_gps_opt_in_escalation_and_notification_payloads(client, admin_headers, mailbox, monkeypatch):
    monkeypatch.setattr(config, "EXPO_PUSH_ENABLED", True)
    monkeypatch.setattr(config, "PROXIMITY_MODERATE_RADIUS_KM", 2.0)
    monkeypatch.setattr(config, "PROXIMITY_HIGH_RADIUS_KM", 5.0)
    accounts = {}
    installations = {}
    for label, km, version, language, modes in (
        ("moderate", 1.5, 1, "en", {"proximity": True, "saved": True, "foreground": True, "nearby": True}),
        ("high", 4.1, 2, "hi", {"proximity": True, "saved": True}),
        ("legacy", 4.2, 0, "en", {"proximity": True, "saved": True}),
        ("far", 5.4, 1, "en", {"proximity": True, "saved": True}),
        ("opted-out", 1, 1, "en", {"saved": True, "foreground": True}),
        ("moving", 8, 1, "en", {"proximity": True, "foreground": True}),
    ):
        _, headers = sign_in(client, mailbox, f"proximity-{label}@example.com", at(km))
        accounts[label] = headers
        assert client.put(f"{BASE}/alert-preferences", headers=headers, json={"radius_km": 10}).status_code == 200
        preferences(client, headers, **modes)
        installations[label] = register(client, headers, version, language)
    extra = register(client, accounts["moderate"], 0)

    report, _ = submit(client, accounts["moving"])
    incident, alert = approve(client, admin_headers, report, "moderate")
    with SessionLocal() as db:
        rows = [(delivery, device) for delivery, device in queued_for(db, alert)
                if device.installation in {*installations.values(), extra}]
        assert [(delivery.event_key, device.installation) for delivery, device in rows] == [
            (f"urgent:{alert}:moderate", installations["moderate"]),
        ]
        delivery, device = rows[0]
        medium_id = delivery.notification_id
        citizen = db.get(Citizen, int(accounts["moderate"]["X-Citizen-Account"]))
        payload = citizen_push._push_content(db, citizen, device, delivery, utcnow())
        assert payload["channelId"] == "forest-guard-proximity-moderate-v1"
        assert payload["title"] == "Nearby Wildlife Warning"
        assert "verified tiger sighting has been reported" in payload["body"]
        assert payload["priority"] == "high" and 0 < payload["ttl"] <= 600
        assert payload["data"]["incident_id"] == incident
        assert not ({"lat", "lon", "distance_km"} & payload["data"].keys())

    assert not check(client, accounts["moderate"], 0)  # Same citizen already claimed via saved location.
    assert not check(client, accounts["opted-out"], 0)
    assert not check(client, accounts["moving"], 2.1)
    assert not check(client, accounts["moving"], 0, accuracy=201)
    assert not check(client, accounts["moving"], 1.95, accuracy=100)
    with ThreadPoolExecutor(max_workers=2) as pool:
        checks = [pool.submit(check, client, accounts["moving"], 1.5) for _ in range(2)]
        moving = [item for task in checks for item in task.result()]
    assert [(item["alert_id"], item["severity"]) for item in moving] == [(alert, "moderate")]
    assert not check(client, accounts["moving"], 1.5)
    assert client.put(f"{BASE}/saved-location", headers=accounts["moving"], json=at(1.5)).status_code == 200
    preferences(client, accounts["moving"], proximity=True, foreground=True, saved=True)
    with SessionLocal.begin() as db:
        assert citizen_push.queue_proximity(db, db.get(Alert, alert), db.get(Incident, incident), utcnow()) == set()
    preferences(client, accounts["moving"], proximity=True, foreground=True, saved=False)
    assert client.post(f"{BASE}/push/open", headers=accounts["high"], json={"id": medium_id}).status_code == 404
    # The account has two devices. Only the selected session can redeem the delivery.
    assert extra != installations["moderate"]
    assert client.post(f"{BASE}/push/open", headers=accounts["moderate"], json={"id": medium_id}).json() == {
        "screen": "warning", "alert_id": alert,
    }
    details = client.get(f"{BASE}/warnings/{alert}", headers=accounts["moving"]).json()
    assert details["approximate_locations"] == [{"lat": 13.0, "lon": 77.6}]
    assert details["uncertainty_radius_m"] == 8000

    for _ in range(2):
        escalation = client.patch(f"/api/incidents/{incident}", headers=admin_headers, json={
            "risk_level": "high", "risk_reason": "Authority verified an escalation",
        })
        assert escalation.status_code == 200, escalation.text
    assert not check(client, accounts["moving"], 5.1)
    assert [(item["alert_id"], item["severity"]) for item in check(client, accounts["moving"], 4.1)] == [(alert, "high")]
    assert not check(client, accounts["moving"], 4.1)
    with SessionLocal() as db:
        rows = [(delivery, device) for delivery, device in queued_for(db, alert)
                if device.installation in {*installations.values(), extra}]
        assert {(delivery.event_key, device.installation) for delivery, device in rows} == {
            (f"urgent:{alert}:moderate", installations["moderate"]),
            *{(f"urgent:{alert}:high", installations[label]) for label in ("moderate", "high", "legacy")},
        }
        assert db.get(CitizenProximityWarning, (int(accounts["moving"]["X-Citizen-Account"]), incident)).severity_rank == 2
        for delivery, device in rows:
            if device.installation == installations["moderate"] and delivery.event_key.endswith("moderate"):
                citizen = db.get(Citizen, int(accounts["moderate"]["X-Citizen-Account"]))
                assert citizen_push._push_content(db, citizen, device, delivery, utcnow()) is None
            if device.installation in (installations["high"], installations["legacy"]):
                label = "high" if device.channel_version else "legacy"
                citizen = db.get(Citizen, int(accounts[label]["X-Citizen-Account"]))
                message = citizen_push._push_content(db, citizen, device, delivery, utcnow())
                assert message["priority"] == "high"
                if label == "high":
                    assert message["channelId"] == "forest-guard-proximity-high-v2"
                    assert message["title"] == "अत्यावश्यक वन्यजीव चेतावनी"
                    assert "बाघ" in message["body"]
                else:
                    assert message["channelId"] == "forest-guard-alerts"
                    assert message["sound"] == "default" and message["data"]["kind"] == "map"
                    legacy_id = delivery.notification_id
    assert client.post(f"{BASE}/push/open", headers=accounts["legacy"], json={"id": legacy_id}).json() == {
        "screen": "map", "alert_id": alert,
    }
    assert client.patch(f"/api/incidents/{incident}", headers=admin_headers, json={"status": "resolved"}).status_code == 200
    assert client.get(f"{BASE}/warnings/{alert}", headers=accounts["moving"]).status_code == 404
    assert client.post(f"{BASE}/push/open", headers=accounts["legacy"], json={"id": legacy_id}).status_code == 404


@pytest.mark.parametrize("state", ["low", "unverified", "resolved", "simulated", "stale"])
def test_ineligible_warnings_and_normal_low_risk_delivery(client, admin_headers, mailbox, monkeypatch, state):
    monkeypatch.setattr(config, "EXPO_PUSH_ENABLED", True)
    _, owner = sign_in(client, mailbox, f"proximity-owner-{state}@example.com", POINT)
    _, recipient = sign_in(client, mailbox, f"proximity-recipient-{state}@example.com", POINT)
    preferences(client, recipient, nearby=True, proximity=True, saved=True, foreground=True)
    installation = register(client, recipient)
    report, _ = submit(client, owner)

    if state == "unverified":
        assert not check(client, recipient, 0)
        return
    with SessionLocal.begin() as db:
        sighting = db.get(SightingReport, report)
        if state == "simulated":
            sighting.is_simulated = True
        if state == "stale":
            sighting.created_at = utcnow() - timedelta(days=2)
    if state == "resolved":
        monkeypatch.setattr(config, "EXPO_PUSH_ENABLED", False)
    incident, alert = approve(client, admin_headers, report, "low" if state == "low" else "high")
    if state == "resolved":
        assert client.patch(f"/api/incidents/{incident}", headers=admin_headers, json={"status": "resolved"}).status_code == 200
        monkeypatch.setattr(config, "EXPO_PUSH_ENABLED", True)
    assert not check(client, recipient, 0)
    with SessionLocal() as db:
        items = [(delivery, device) for delivery, device in queued_for(db, alert) if device.installation == installation]
        assert all(not delivery.event_key.startswith("urgent:") for delivery, device in items)
        if state == "low":
            delivery, device = items[0]
            citizen = db.get(Citizen, int(recipient["X-Citizen-Account"]))
            payload = citizen_push._push_content(db, citizen, device, delivery, utcnow())
            assert payload["channelId"] == "forest-guard-nearby-v1"
            assert payload["data"]["kind"] == "map" and "priority" not in payload
        if state == "simulated":
            assert not items
            assert client.get(f"{BASE}/warnings/{alert}", headers=recipient).status_code == 404


def test_demo_push_targets_only_the_allowlisted_session_installation(client, mailbox, monkeypatch):
    monkeypatch.setattr(config, "EXPO_PUSH_ENABLED", True)
    email = "proximity-device-test@example.com"
    monkeypatch.setattr(config, "PROXIMITY_TEST_EMAIL", email)
    profile, demo = sign_in(client, mailbox, email, POINT)
    _, other = sign_in(client, mailbox, "proximity-other-device@example.com", POINT)
    own = register(client, demo, language="hi")
    second = register(client, demo)
    foreign = register(client, other)
    test_body = {"installation": own, "severity": "high", "request_id": str(uuid4())}
    assert client.get(f"{BASE}/push/test", headers=other).json() == {"enabled": False}
    assert client.get(f"{BASE}/push/test", headers=demo).json() == {"enabled": True}
    assert client.post(f"{BASE}/push/test", headers=other, json=test_body).status_code == 404
    assert client.post(f"{BASE}/push/test", headers=demo, json={**test_body, "installation": foreign}).status_code == 404
    assert client.post(f"{BASE}/push/test", headers=demo, json=test_body).status_code == 202
    assert client.post(f"{BASE}/push/test", headers=demo, json=test_body).status_code == 202
    assert client.post(f"{BASE}/push/test", headers=demo, json={**test_body, "request_id": str(uuid4())}).status_code == 429
    with SessionLocal() as db:
        rows = db.execute(select(CitizenPushDelivery, CitizenPushDevice).join(CitizenPushDevice)
                          .where(CitizenPushDelivery.event_key.like("test:%"),
                                 CitizenPushDevice.installation.in_([own, second, foreign]))).all()
        assert len(rows) == 1 and rows[0][1].installation == own
        delivery, device = rows[0]
        citizen = db.get(Citizen, profile["id"])
        payload = citizen_push._push_content(db, citizen, device, delivery, utcnow())
        assert payload["title"].startswith("परीक्षण · ")
        assert payload["data"]["test"] is True and "alert_id" not in payload["data"]
        test_id = delivery.notification_id
    assert client.post(f"{BASE}/push/open", headers=demo, json={"id": test_id}).json() == {"screen": "test"}
