from __future__ import annotations

import hashlib
import hmac
import os
from typing import Callable

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy.orm import Session

from backend import config
from backend.database.session import get_db
from backend.models import User

security = HTTPBearer(auto_error=False)
_serializer = URLSafeTimedSerializer(config.SECRET_KEY, salt="forest-guard-auth")

PBKDF2_ITERATIONS = 240_000


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algorithm, iterations, salt_hex, digest_hex = stored.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iterations)
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def create_token(user: User, *, authority_demo: bool = False) -> str:
    payload = {"uid": user.id, "role": user.role, "name": user.name}
    if authority_demo:
        payload["authority_demo"] = True
        payload["authority_demo_email"] = user.email
    return _serializer.dumps(payload)


def read_token(token: str) -> dict:
    try:
        payload = _serializer.loads(token, max_age=config.TOKEN_MAX_AGE_SECONDS)
    except SignatureExpired as exc:
        raise HTTPException(status_code=401, detail="Session expired. Please sign in again.") from exc
    except BadSignature as exc:
        raise HTTPException(status_code=401, detail="Invalid session token.") from exc
    if payload.get("authority_demo") and not config.authority_demo_accounts_allowed():
        raise HTTPException(status_code=401, detail="Invalid session token.")
    return payload


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> User:
    if credentials is None:
        raise HTTPException(status_code=401, detail="Authentication required.")
    payload = read_token(credentials.credentials)
    user = db.get(User, payload.get("uid"))
    if not user or not _demo_user_matches(payload, user, db):
        raise HTTPException(status_code=401, detail="Account not found.")
    return user


def get_optional_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> User | None:
    if credentials is None:
        return None
    try:
        payload = read_token(credentials.credentials)
    except HTTPException:
        return None
    user = db.get(User, payload.get("uid"))
    return user if user and _demo_user_matches(payload, user, db) else None



def _demo_user_matches(payload, user, db):
    from backend.services.authority_demo import DEMO_OFFICERS, GREATER_NOIDA_EMAIL, demo_officer

    if user.email == GREATER_NOIDA_EMAIL and config.APP_ENV != "development":
        return False
    if not payload.get("authority_demo"):
        return True
    if user.role != payload.get("role") or user.email != payload.get("authority_demo_email"):
        return False
    account = next((key for key, (email, _, _) in DEMO_OFFICERS.items() if email == user.email), None)
    return account is None or demo_officer(db, account) is not None


def require_roles(*roles: str) -> Callable:
    def _dependency(user: User = Depends(get_current_user)) -> User:
        if roles and user.role not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Your role does not have access to this resource.",
            )
        return user

    return _dependency


require_guard = require_roles("guard", "range_officer", "admin")
require_reviewer = require_roles("range_officer", "admin")
require_admin = require_roles("admin")
