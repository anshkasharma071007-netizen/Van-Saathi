from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from backend import config, main
from backend.api.deps import hash_password
from backend.database.session import create_database_engine, get_db
from backend.models import User
from backend.services import report_analysis
from tools.provision_greater_noida import EMAIL, NAME, provision

@pytest.fixture
def authority_db(tmp_path, monkeypatch):
    engine = create_database_engine(f"sqlite:///{tmp_path / 'authority.db'}")
    sessions = sessionmaker(engine)
    with engine.begin() as conn:
        alembic = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
        alembic.attributes["connection"] = conn
        command.upgrade(alembic, "head")

    def get_test_db():
        with sessions() as db:
            yield db

    monkeypatch.setattr(config, "APP_ENV", "development")
    monkeypatch.setattr(config, "AUTHORITY_DEMO_ACCOUNTS_ENABLED", True)
    monkeypatch.setattr(config, "DEMO_MODE", False)
    monkeypatch.setenv("SEED_ON_START", "false")
    monkeypatch.setattr(main, "SessionLocal", sessions)
    monkeypatch.setattr(report_analysis, "run_worker", lambda stop: None)
    monkeypatch.setitem(main.app.dependency_overrides, get_db, get_test_db)
    yield sessions
    engine.dispose()


def test_only_greater_noida_officer_is_offered(authority_db, monkeypatch):
    with TestClient(main.app) as client:
        assert client.get("/api/auth/demo-accounts").json() == {"enabled": True, "accounts": {}}
        assert client.post("/api/auth/demo-login").status_code == 404
        with authority_db.begin() as db:
            assert db.scalars(select(User)).all() == []
            provision(db, "Private development password")
        options = client.get("/api/auth/demo-accounts")
        assert options.json() == {"enabled": True, "accounts": {"range_officer": {"name": "Range Officer"}}}
        assert options.headers["Cache-Control"] == "private, no-store"
        response = client.post("/api/auth/demo-login")
        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "private, no-store"
        user = response.json()["user"]
        assert user["email"] == EMAIL and user["role"] == "range_officer"
        assert [item["name"] for item in user["jurisdictions"]] == [NAME]
        headers = {"Authorization": f"Bearer {response.json()['token']}"}
        assert client.get("/api/auth/me", headers=headers).status_code == 200
        assert client.post("/api/risk/config/reset", headers=headers).status_code == 403

        for app_env, flag in (("development", False), ("production", True)):
            monkeypatch.setattr(config, "APP_ENV", app_env)
            monkeypatch.setattr(config, "AUTHORITY_DEMO_ACCOUNTS_ENABLED", flag)
            assert client.get("/api/auth/demo-accounts").json() == {"enabled": False, "accounts": {}}
            assert client.post("/api/auth/demo-login").status_code == 404
            assert client.get("/api/auth/me", headers=headers).status_code == 401
        assert client.post("/api/auth/login", json={"email": EMAIL, "password": "Private development password"}).status_code == 401


def test_demo_requires_exact_assignment_and_preserves_other_users(authority_db):
    from backend.models.entities import AuthorityJurisdiction, Jurisdiction

    password = "Existing administrator password"
    original_hash = hash_password(password)
    with authority_db.begin() as db:
        db.add(User(email="admin@forestguard.ai", name="Existing officer", role="admin", password_hash=original_hash))
        provision(db, "Private development password")
        officer = db.scalar(select(User).where(User.email == EMAIL))
        extra = Jurisdiction(name="Other jurisdiction", boundary={"type": "Polygon", "coordinates": []})
        db.add(extra)
        db.flush()
        db.add(AuthorityJurisdiction(user_id=officer.id, jurisdiction_id=extra.id))

    with TestClient(main.app) as client:
        assert client.get("/api/auth/demo-accounts").json()["accounts"] == {}
        assert client.post("/api/auth/demo-login").status_code == 404
        assert client.post("/api/auth/login", json={"email": "admin@forestguard.ai", "password": password}).status_code == 200
    with authority_db() as db:
        saved = db.scalar(select(User).where(User.email == "admin@forestguard.ai"))
        assert (saved.name, saved.role, saved.password_hash) == ("Existing officer", "admin", original_hash)


def test_operational_simulation_is_scoped_and_suppresses_publication(authority_db, monkeypatch):
    from backend.api.routes_jurisdictions import JurisdictionInput, add_jurisdiction, replace_assignments
    from backend.models import SightingReport
    from backend.models.entities import Citizen
    from backend.services import incident_lifecycle
    from backend.services.authority_demo import MOHAN_EMAIL, MOHAN_NAME
    from tools.seed_mohan import BOUNDARY

    with authority_db.begin() as db:
        provision(db, "Private development password")
        jurisdiction = add_jurisdiction(db, JurisdictionInput(name=MOHAN_NAME, boundary=BOUNDARY))
        mohan = User(name="Vikram Rawat", email=MOHAN_EMAIL, role="range_officer",
                     password_hash=hash_password("Private Mohan test password"))
        citizen = Citizen(name="Fictional Reporter", email="reporter@example.invalid")
        db.add_all([mohan, citizen])
        db.flush()
        replace_assignments(db, mohan, {jurisdiction.id})
        report = SightingReport(reference_code="MOHAN-TEST", citizen_id=citizen.id, jurisdiction_id=jurisdiction.id,
                                lat=29.5452, lon=79.1045, is_simulated=True, species="leopard",
                                title="Leopard at the tree line", reporter_name=citizen.name,
                                description="Fictional sighting for the regression test.")
        db.add(report)
        db.flush()
        report_id, range_id = report.id, jurisdiction.id

    with TestClient(main.app) as client:
        with monkeypatch.context() as push:
            push.setattr(config, "EXPO_PUSH_ENABLED", True)
            queued = []
            push.setattr(incident_lifecycle, "queue_report", lambda *args: queued.append(args))
            assert set(client.get("/api/auth/demo-accounts").json()["accounts"]) == {"range_officer", "mohan"}
            responses = [client.post("/api/auth/demo-login", params={"account": account})
                         for account in ("mohan", "range_officer")]
            assert all(response.status_code == 200 for response in responses)
            mohan_headers, noida_headers = [{"Authorization": f"Bearer {r.json()['token']}"} for r in responses]
            assert client.get(f"/api/reports/{report_id}", headers=noida_headers).status_code == 404
            approved = client.patch(f"/api/reports/{report_id}", headers=mohan_headers, json={"status": "verified"})
            assert approved.status_code == 200, approved.text
            incident_id = approved.json()["report"]["incident_id"]
            incident = client.get(f"/api/incidents/{incident_id}", headers=mohan_headers).json()
            assert incident["incident"]["is_public"] is False
            assert incident["alert"]["is_simulated"] is True
            assert client.get(f"/api/incidents/{incident_id}", headers=noida_headers).status_code == 404
            assert client.get("/api/community/alerts").json()["items"] == []
            assert client.get("/api/community/summary").json()["active_advisories"] == 0
            dashboard = client.get("/api/operations/dashboard", headers=mohan_headers).json()
            assert dashboard["summary"]["active"] == 1
            assert dashboard["species_distribution"] == {"Indian leopard": 1}
            assert dashboard["has_simulated_reports"] is True
            assert client.get("/api/operations/map", params={"jurisdiction_id": range_id},
                              headers=mohan_headers).json()["reports"][0]["is_simulated"] is True
            assert client.get("/api/analytics?operational=true", headers=mohan_headers).json()["totals"]["incidents"] == 1
            assert client.get("/api/analytics?operational=true", headers=noida_headers).json()["totals"]["incidents"] == 0
            assert client.post(f"/api/alerts/{incident['alert']['id']}/resolve", headers=mohan_headers,
                               json={"note": "Simulated patrol complete."}).status_code == 200
            assert queued == []
