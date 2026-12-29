"""Authentication.

Operators: Firebase ID token in `Authorization: Bearer <token>`, with a custom claim `role`
in OPERATOR_ROLES. Monitoring data also needs `X-Browser-Proof` from a registered browser key (require_browser):
the team shares one login, so the browser decides whose data a request may see (see browsers.py).
Senders: in `X-Worker-Key`, either a session ingest token (data stored as that session owner's) or a shared
worker key (the laptop worker; its data has no owner and no browser can see it). Never a user token.
"""

import hmac
from dataclasses import dataclass
from functools import lru_cache
from typing import Annotated, Any, Protocol

import firebase_admin
from fastapi import Depends, Header, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from firebase_admin import auth as fb_auth

from .browsers import (
    PROOF_HEADER,
    BrowserPrincipal,
    BrowserRegistry,
    ReplayGuard,
    signed_path,
    verify_proof,
)
from .config import Settings, get_settings
from .dependencies import get_browser_registry, get_replay_guard, get_session_registry
from .errors import ApiError
from .services.sessions import TOKEN_PREFIX, SessionRegistry

_BEARER = {"WWW-Authenticate": "Bearer"}


@dataclass(frozen=True)
class Principal:
    uid: str
    role: str | None
    email: str | None = None


class TokenVerifier(Protocol):
    def verify(self, token: str) -> dict[str, Any]: ...


class FirebaseTokenVerifier:
    """Verifies Firebase ID tokens. With FIREBASE_AUTH_EMULATOR_HOST set, accepts emulator tokens."""

    def __init__(self, project_id: str) -> None:
        name = "nigahsense-auth"
        try:
            self._app = firebase_admin.get_app(name)
        except ValueError:
            # Token verification needs only the project ID (public keys are fetched by the SDK).
            self._app = firebase_admin.initialize_app(credential=None, options={"projectId": project_id}, name=name)

    def verify(self, token: str) -> dict[str, Any]:
        return fb_auth.verify_id_token(token, app=self._app, check_revoked=False)


@lru_cache
def _verifier_for(project_id: str) -> FirebaseTokenVerifier:
    return FirebaseTokenVerifier(project_id)


def get_token_verifier(settings: Annotated[Settings, Depends(get_settings)]) -> TokenVerifier:
    return _verifier_for(settings.firebase_project_id)


_bearer = HTTPBearer(auto_error=False)


def require_operator(
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    settings: Annotated[Settings, Depends(get_settings)],
    verifier: Annotated[TokenVerifier, Depends(get_token_verifier)],
) -> Principal:
    if creds is None or creds.scheme.lower() != "bearer" or not creds.credentials:
        raise ApiError(401, "unauthenticated", "Sign in required.", headers=_BEARER)
    try:
        claims = verifier.verify(creds.credentials)
    except Exception:
        raise ApiError(401, "invalid_token", "The sign-in token is invalid or expired.", headers=_BEARER) from None
    role = claims.get("role")
    if role not in settings.operator_role_set():
        raise ApiError(403, "forbidden", "This account is not allowed to use operator features.")
    return Principal(uid=str(claims.get("uid") or claims.get("sub")), role=role, email=claims.get("email"))


def require_zone_editor(
    principal: Annotated[Principal, Depends(require_operator)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Principal:
    """A signed-in operator whose role may create or change zones (ZONE_EDITOR_ROLES, default supervisor and admin)."""
    if principal.role not in settings.zone_editor_role_set():
        raise ApiError(403, "forbidden", "Only supervisors and admins can change zones.")
    return principal


def require_browser(
    request: Request,
    principal: Annotated[Principal, Depends(require_operator)],
    registry: Annotated[BrowserRegistry, Depends(get_browser_registry)],
    guard: Annotated[ReplayGuard, Depends(get_replay_guard)],
) -> BrowserPrincipal:
    """A signed-in operator AND a proof from a registered, not forgotten browser key, made for this request.
    The returned owner_id is the only owner whose monitoring data this request may read or change."""

    def key_for(header: dict) -> dict:
        return registry.active(str(header.get("kid") or "")).public_key

    header, _ = verify_proof(request.headers.get(PROOF_HEADER), request.method, signed_path(request), key_for, guard)
    record = registry.active(str(header["kid"]))
    return BrowserPrincipal(browser_id=record.browser_id, owner_id=record.owner_id)


@dataclass(frozen=True)
class IngestSource:
    """Who sent worker data: a monitoring session (owner_id set) or the laptop worker key (owner_id None)."""

    owner_id: str | None = None
    session_id: str | None = None


def require_ingest(
    settings: Annotated[Settings, Depends(get_settings)],
    sessions: Annotated[SessionRegistry, Depends(get_session_registry)],
    x_worker_key: Annotated[str | None, Header()] = None,
) -> IngestSource:
    supplied = x_worker_key or ""
    if supplied.startswith(TOKEN_PREFIX):
        session = sessions.resolve(supplied)
        if session is None:
            raise ApiError(401, "invalid_worker_key", "This session has ended or its token is not valid.")
        return IngestSource(owner_id=session.owner_id, session_id=session.session_id)
    require_worker(settings, x_worker_key)
    return IngestSource()


def require_worker(
    settings: Annotated[Settings, Depends(get_settings)],
    x_worker_key: Annotated[str | None, Header()] = None,
) -> None:
    keys = settings.worker_keys()
    if not keys:
        raise ApiError(503, "ingestion_disabled", "Event ingestion is not configured on this server.")
    supplied = (x_worker_key or "").encode()
    # Compare against every key so timing does not reveal which key matched.
    ok = False
    for key in keys:
        ok |= hmac.compare_digest(supplied, key.encode())
    if not ok:
        raise ApiError(401, "invalid_worker_key", "A valid X-Worker-Key header is required.")
