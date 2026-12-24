import json
import secrets
import time
import uuid
from pathlib import Path
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from jwt.algorithms import ECAlgorithm

from app.browsers import BrowserRegistry, ReplayGuard
from app.config import Settings, get_settings
from app.dependencies import (
    get_browser_registry,
    get_document_store,
    get_evidence_repository,
    get_live_hub,
    get_live_runner,
    get_preview_store,
    get_push_repository,
    get_replay_guard,
    get_repository,
    get_response_state,
    get_session_registry,
    get_zone_repository,
)
from app.main import create_app
from app.repositories.memory import (
    MemoryBrowserRepository,
    MemoryDocumentStore,
    MemoryEvidenceRepository,
    MemoryIncidentRepository,
    MemoryPushRepository,
    MemorySessionRepository,
    MemoryZoneRepository,
)
from app.security import get_token_verifier
from app.services.live import LiveHub
from app.services.previews import PreviewStore
from app.services.response import ResponseState
from app.services.sessions import SessionRegistry

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
WORKER_KEY = "test-worker-key-1234567890"


class FakeVerifier:
    """Maps fixed test tokens to claims, standing in for Firebase token verification."""

    TOKENS = {
        "operator-token": {"uid": "op-1", "role": "operator", "email": "op@example.test"},
        "supervisor-token": {"uid": "sup-1", "role": "supervisor"},
        "admin-token": {"uid": "adm-1", "role": "admin"},
        "viewer-token": {"uid": "viewer-1", "role": "viewer"},
        "norole-token": {"uid": "nobody-1"},
    }

    def verify(self, token: str) -> dict[str, Any]:
        if token not in self.TOKENS:
            raise ValueError("bad token")
        return self.TOKENS[token]


@pytest.fixture
def settings() -> Settings:
    return Settings(app_env="test", storage_backend="memory", worker_api_keys=WORKER_KEY, firebase_project_id="demo-nigahsense")


@pytest.fixture
def repo() -> MemoryIncidentRepository:
    return MemoryIncidentRepository()


@pytest.fixture
def zone_repo() -> MemoryZoneRepository:
    return MemoryZoneRepository()


@pytest.fixture
def preview_store() -> PreviewStore:
    return PreviewStore()


@pytest.fixture
def hub() -> LiveHub:
    return LiveHub()


@pytest.fixture
def evidence_repo() -> MemoryEvidenceRepository:
    return MemoryEvidenceRepository()


@pytest.fixture
def push_repo() -> MemoryPushRepository:
    return MemoryPushRepository()


@pytest.fixture
def browsers() -> BrowserRegistry:
    return BrowserRegistry(MemoryBrowserRepository())


@pytest.fixture
def sessions() -> SessionRegistry:
    return SessionRegistry(MemorySessionRepository(), grace_seconds=60)


@pytest.fixture
def response_state() -> ResponseState:
    """Work the timer hands to other threads runs at once in tests."""
    return ResponseState(submit=lambda fn, *args: fn(*args))


class FakeRunner:
    """Stands in for the Modal GPU runner (live/app.py): one session at a time, LiveKit passes as plain strings."""

    def __init__(self) -> None:
        self.session: dict | None = None
        self.calls: list[tuple[str, dict]] = []

    def call(self, path: str, body: dict | None = None) -> dict:
        body = body or {}
        self.calls.append((path, body))
        if path == "/internal/start":
            if self.session is None:
                self.session = dict(body)
            return self.state()
        if path == "/internal/stop":
            stopped = None
            if self.session and self.session["owner"] == body["owner"]:
                stopped, self.session = self.session["id"], None
            return {**self.state(), "stopped_id": stopped}
        if path == "/internal/state":
            return self.state()
        if path == "/internal/join":
            return {"url": "wss://livekit.test", "token": f"pass-for-{body['room']}", "identity": f"{body['camera'] or 'view'}.x-{body['device']}"}
        raise AssertionError(path)

    def state(self) -> dict:
        if self.session is None:
            return {"state": "off", "text": "Monitoring is off."}
        return {"state": "monitoring", "text": "Monitoring 1 camera.", "id": self.session["id"], "owner": self.session["owner"]}


@pytest.fixture
def runner() -> FakeRunner:
    return FakeRunner()


@pytest.fixture
def app(settings: Settings, repo: MemoryIncidentRepository, zone_repo: MemoryZoneRepository,
        preview_store: PreviewStore, hub: LiveHub, evidence_repo: MemoryEvidenceRepository, push_repo: MemoryPushRepository,
        browsers: BrowserRegistry, sessions: SessionRegistry, runner: FakeRunner,
        response_state: ResponseState):
    app = create_app()
    guard = ReplayGuard()
    documents = MemoryDocumentStore()
    app.dependency_overrides[get_document_store] = lambda: documents
    app.dependency_overrides[get_browser_registry] = lambda: browsers
    app.dependency_overrides[get_replay_guard] = lambda: guard
    app.dependency_overrides[get_session_registry] = lambda: sessions
    app.dependency_overrides[get_response_state] = lambda: response_state
    app.dependency_overrides[get_live_runner] = lambda: runner
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[get_zone_repository] = lambda: zone_repo
    app.dependency_overrides[get_preview_store] = lambda: preview_store
    app.dependency_overrides[get_live_hub] = lambda: hub
    app.dependency_overrides[get_evidence_repository] = lambda: evidence_repo
    app.dependency_overrides[get_push_repository] = lambda: push_repo
    app.dependency_overrides[get_token_verifier] = lambda: FakeVerifier()
    return app


class TestBrowser:
    """One browser profile: a P-256 key pair, as the website makes it with WebCrypto."""

    def __init__(self) -> None:
        self.private = ec.generate_private_key(ec.SECP256R1())
        self.jwk = json.loads(ECAlgorithm.to_jwk(self.private.public_key()))
        self.jwk = {k: self.jwk[k] for k in ("kty", "crv", "x", "y")}
        self.browser_id: str | None = None
        self.recovery_code: str | None = None

    def proof(self, method: str, path: str, *, with_jwk: bool = False, t: float | None = None, jti: str | None = None) -> str:
        header = {"typ": "spx-proof", **({"jwk": self.jwk} if with_jwk else {"kid": self.browser_id})}
        payload = {"m": method.upper(), "p": path, "t": int(time.time() if t is None else t), "j": jti or secrets.token_urlsafe(16)}
        return jwt.encode(payload, self.private, algorithm="ES256", headers=header)


class SigningClient(TestClient):
    """A test client that plays browser profiles. Headers understood (and removed before sending):
    - `X-Test-Browser: <name>`: sign the request with that browser's key (registered on first use with the token sent);
    - `X-Worker-Key: @session:<name>`: replaced by an ingest token of a monitoring session owned by that browser."""

    __test__ = False

    def __init__(self, app, sessions: SessionRegistry) -> None:
        super().__init__(app)
        self.browsers: dict[str, TestBrowser] = {}
        self.owner: dict[str, str] = {}
        self._sessions = sessions
        self._tokens: dict[str, str] = {}

    def browser(self, name: str, token: str = "supervisor-token") -> TestBrowser:
        b = self.browsers.get(name)
        if b is None:
            b = self.browsers[name] = TestBrowser()
            r = super().request("POST", "/v1/browsers", json={"public_key": b.jwk, "label": name},
                                headers={"Authorization": f"Bearer {token}", "X-Browser-Proof": b.proof("POST", "/v1/browsers", with_jwk=True)})
            assert r.status_code == 200, r.text
            b.browser_id, b.recovery_code = r.json()["browser_id"], r.json()["recovery_code"]
            self.owner[name] = self.app.dependency_overrides[get_browser_registry]().get(b.browser_id).owner_id
        return b

    def ingest_token(self, name: str) -> str:
        if name not in self._tokens:
            self.browser(name)
            self._tokens[name] = self._sessions.create(self.owner[name])[1]
        return self._tokens[name]

    def request(self, method, url, *args, headers=None, **kwargs):
        return super().request(method, url, *args, headers=self._sign(method, url, headers), **kwargs)

    def stream(self, method, url, *args, headers=None, **kwargs):
        return super().stream(method, url, *args, headers=self._sign(method, url, headers), **kwargs)

    def _sign(self, method, url, headers):
        headers = dict(headers or {})
        name = headers.pop("X-Test-Browser", None)
        key = headers.get("X-Worker-Key", "")
        if key.startswith("@session:"):
            headers["X-Worker-Key"] = self.ingest_token(key.split(":", 1)[1])
        if name:
            auth = headers.get("Authorization", "")
            b = self.browser(name, auth.removeprefix("Bearer ") if auth.startswith("Bearer ") and auth.endswith("-token") else "supervisor-token")
            path = str(url).split("?", 1)[0]
            headers["X-Browser-Proof"] = b.proof(method, path)
        return headers


@pytest.fixture
def client(app, sessions: SessionRegistry) -> SigningClient:
    return SigningClient(app, sessions)


# Monitoring data now needs the browser that owns it. These play browser "a", and the worker sends as a session of
# browser "a", so the existing tests read their own data. LEGACY_WORKER is the laptop worker key (data with no owner).
WORKER = {"X-Worker-Key": "@session:a"}
LEGACY_WORKER = {"X-Worker-Key": WORKER_KEY}
OPERATOR = {"Authorization": "Bearer operator-token", "X-Test-Browser": "a"}
SUPERVISOR = {"Authorization": "Bearer supervisor-token", "X-Test-Browser": "a"}
ADMIN = {"Authorization": "Bearer admin-token", "X-Test-Browser": "a"}


def load_example(name: str) -> dict[str, Any]:
    return json.loads((CONTRACTS / "examples" / name).read_text(encoding="utf-8"))


def make_event(**overrides: Any) -> dict[str, Any]:
    event = load_example("vision-event.v1.restricted-zone-entry.json")
    event["event_id"] = str(uuid.uuid4())
    event.update(overrides)
    return event
