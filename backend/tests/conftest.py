import json
import uuid
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.dependencies import get_evidence_repository, get_live_hub, get_preview_store, get_push_repository, get_repository, get_zone_repository
from app.main import create_app
from app.repositories.memory import MemoryEvidenceRepository, MemoryIncidentRepository, MemoryPushRepository, MemoryZoneRepository
from app.security import get_token_verifier
from app.services.live import LiveHub
from app.services.previews import PreviewStore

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
def app(settings: Settings, repo: MemoryIncidentRepository, zone_repo: MemoryZoneRepository,
        preview_store: PreviewStore, hub: LiveHub, evidence_repo: MemoryEvidenceRepository, push_repo: MemoryPushRepository):
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[get_zone_repository] = lambda: zone_repo
    app.dependency_overrides[get_preview_store] = lambda: preview_store
    app.dependency_overrides[get_live_hub] = lambda: hub
    app.dependency_overrides[get_evidence_repository] = lambda: evidence_repo
    app.dependency_overrides[get_push_repository] = lambda: push_repo
    app.dependency_overrides[get_token_verifier] = lambda: FakeVerifier()
    return app


@pytest.fixture
def client(app) -> TestClient:
    return TestClient(app)


WORKER = {"X-Worker-Key": WORKER_KEY}
OPERATOR = {"Authorization": "Bearer operator-token"}
SUPERVISOR = {"Authorization": "Bearer supervisor-token"}
ADMIN = {"Authorization": "Bearer admin-token"}


def load_example(name: str) -> dict[str, Any]:
    return json.loads((CONTRACTS / "examples" / name).read_text(encoding="utf-8"))


def make_event(**overrides: Any) -> dict[str, Any]:
    event = load_example("vision-event.v1.restricted-zone-entry.json")
    event["event_id"] = str(uuid.uuid4())
    event.update(overrides)
    return event
