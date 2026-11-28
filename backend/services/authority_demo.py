"""Development sign-in for provisioned range officers."""

from sqlalchemy import select

from backend import config
from backend.models import User
from backend.models.entities import AuthorityJurisdiction, Jurisdiction

GREATER_NOIDA_EMAIL = "greater-noida-officer@example.com"
GREATER_NOIDA_NAME = "Greater Noida (approximate development jurisdiction)"
MOHAN_EMAIL = "mohan.officer@forestguard.ai"
MOHAN_NAME = "Mohan – Corbett Range"
DEMO_OFFICERS = {
    "range_officer": (GREATER_NOIDA_EMAIL, GREATER_NOIDA_NAME, "Range Officer"),
    "mohan": (MOHAN_EMAIL, MOHAN_NAME, "Mohan Range Forest Officer"),
}

# Keep the old published passwords development-only for existing installations.
_LEGACY_DEMO = {
    "admin@forestguard.ai": ("admin", "Admin@123"),
    "guard@forestguard.ai": ("guard", "Guard@123"),
}


def demo_role_for_credentials(email: str, password: str) -> str | None:
    account = _LEGACY_DEMO.get(email)
    return account[0] if account and account[1] == password else None


def demo_officer(db, account):
    if not config.authority_demo_accounts_allowed() or account not in DEMO_OFFICERS:
        return None
    email, jurisdiction, _ = DEMO_OFFICERS[account]
    officer = db.scalar(select(User).where(User.email == email, User.role == "range_officer"))
    if officer is None:
        return None
    assignments = db.scalars(select(Jurisdiction).join(AuthorityJurisdiction).where(
        AuthorityJurisdiction.user_id == officer.id)).all()
    if len(assignments) == 1 and assignments[0].name == jurisdiction and not assignments[0].is_demo:
        return officer
    return None
