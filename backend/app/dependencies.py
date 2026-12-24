"""Wiring: which repositories and services the routes use. Tests override the repositories, stores and the live hub."""

from datetime import timedelta
from functools import lru_cache
from typing import Annotated

from fastapi import Depends

from .browsers import BrowserRegistry, ReplayGuard
from .config import Settings, get_settings
from .repositories.base import (
    DocumentStore,
    EvidenceRepository,
    IncidentRepository,
    PushRepository,
    ZoneRepository,
)
from .repositories.memory import (
    MemoryBrowserRepository,
    MemoryDocumentStore,
    MemoryEvidenceRepository,
    MemoryIncidentRepository,
    MemoryPushRepository,
    MemorySessionRepository,
    MemoryZoneRepository,
)
from .services.evidence import EvidenceService
from .services.incidents import IncidentService
from .services.live import LiveHub
from .services.people import PeopleService
from .services.previews import PreviewStore
from .services.push import PushService, WebPushSender
from .services.response import ResponseService, ResponseState
from .services.runner import HttpLiveRunner, LiveRunner
from .services.sessions import SessionRegistry
from .services.zones import ZoneService


@lru_cache
def _repository_for(backend: str, project_id: str, prefix: str) -> IncidentRepository:
    if backend == "memory":
        return MemoryIncidentRepository()
    from .repositories.firestore import FirestoreIncidentRepository, make_client

    return FirestoreIncidentRepository(make_client(project_id, prefix))


def get_repository(settings: Annotated[Settings, Depends(get_settings)]) -> IncidentRepository:
    return _repository_for(settings.storage_backend, settings.firebase_project_id, settings.firestore_collection_prefix)


def get_incident_service(
    repo: Annotated[IncidentRepository, Depends(get_repository)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> IncidentService:
    return IncidentService(repo, max_future_skew_seconds=settings.max_future_skew_seconds,
                           escalate_after=timedelta(seconds=settings.escalation_seconds) if settings.escalation_seconds else None)


@lru_cache
def _zone_repository_for(backend: str, project_id: str, prefix: str) -> ZoneRepository:
    if backend == "memory":
        return MemoryZoneRepository()
    from .repositories.firestore import FirestoreZoneRepository, make_client

    return FirestoreZoneRepository(make_client(project_id, prefix))


def get_zone_repository(settings: Annotated[Settings, Depends(get_settings)]) -> ZoneRepository:
    return _zone_repository_for(settings.storage_backend, settings.firebase_project_id, settings.firestore_collection_prefix)


def get_zone_service(repo: Annotated[ZoneRepository, Depends(get_zone_repository)]) -> ZoneService:
    return ZoneService(repo)


_preview_store = PreviewStore()


def get_preview_store() -> PreviewStore:
    """One in-memory store per API process (see services/previews.py). Tests override this."""
    return _preview_store


_live_hub = LiveHub()


def get_live_hub() -> LiveHub:
    """One in-memory publisher per API process (see services/live.py). Tests override this."""
    return _live_hub


@lru_cache
def _evidence_repository_for(backend: str, project_id: str, prefix: str) -> EvidenceRepository:
    if backend == "memory":
        return MemoryEvidenceRepository()
    from .repositories.firestore import FirestoreEvidenceRepository, make_client

    return FirestoreEvidenceRepository(make_client(project_id, prefix))


def get_evidence_repository(settings: Annotated[Settings, Depends(get_settings)]) -> EvidenceRepository:
    return _evidence_repository_for(settings.storage_backend, settings.firebase_project_id, settings.firestore_collection_prefix)


def get_evidence_service(repo: Annotated[EvidenceRepository, Depends(get_evidence_repository)]) -> EvidenceService:
    return EvidenceService(repo)


@lru_cache
def _push_repository_for(backend: str, project_id: str, prefix: str) -> PushRepository:
    if backend == "memory":
        return MemoryPushRepository()
    from .repositories.firestore import FirestorePushRepository, make_client

    return FirestorePushRepository(make_client(project_id, prefix))


def get_push_repository(settings: Annotated[Settings, Depends(get_settings)]) -> PushRepository:
    return _push_repository_for(settings.storage_backend, settings.firebase_project_id, settings.firestore_collection_prefix)


@lru_cache
def push_sender_for(private_key: str, subject: str) -> WebPushSender:
    return WebPushSender(private_key, subject)


def get_push_sender(settings: Annotated[Settings, Depends(get_settings)]) -> WebPushSender | None:
    key = settings.vapid_private_key.get_secret_value().strip()
    return push_sender_for(key, settings.vapid_subject) if key else None


def get_push_service(
    repo: Annotated[PushRepository, Depends(get_push_repository)],
    sender: Annotated[WebPushSender | None, Depends(get_push_sender)],
) -> PushService:
    return PushService(repo, sender, sender.public_key if sender else None)


# ---------------------------------------------------------------- browser keys, sessions, live runner
@lru_cache
def _browser_registry_for(backend: str, project_id: str, prefix: str, per_day: int) -> BrowserRegistry:
    if backend == "memory":
        return BrowserRegistry(MemoryBrowserRepository(), per_day=per_day)
    from .repositories.firestore import FirestoreBrowserRepository, make_client

    return BrowserRegistry(FirestoreBrowserRepository(make_client(project_id, prefix)), per_day=per_day)


def get_browser_registry(settings: Annotated[Settings, Depends(get_settings)]) -> BrowserRegistry:
    """One per process: it caches browser records (Firestore reads cost quota). Tests override this."""
    return _browser_registry_for(settings.storage_backend, settings.firebase_project_id, settings.firestore_collection_prefix, settings.browser_registrations_per_day)


_replay_guard = ReplayGuard()


def get_replay_guard() -> ReplayGuard:
    return _replay_guard


@lru_cache
def _session_registry_for(backend: str, project_id: str, prefix: str, grace: int) -> SessionRegistry:
    if backend == "memory":
        return SessionRegistry(MemorySessionRepository(), grace)
    from .repositories.firestore import FirestoreSessionRepository, make_client

    return SessionRegistry(FirestoreSessionRepository(make_client(project_id, prefix)), grace)


def get_session_registry(settings: Annotated[Settings, Depends(get_settings)]) -> SessionRegistry:
    return _session_registry_for(settings.storage_backend, settings.firebase_project_id, settings.firestore_collection_prefix, settings.session_end_grace_seconds)


def get_live_runner(settings: Annotated[Settings, Depends(get_settings)]) -> LiveRunner | None:
    key = settings.live_runner_key.get_secret_value().strip()
    return HttpLiveRunner(settings.live_runner_url, key) if settings.live_runner_url.strip() and key else None


# ---------------------------------------------------------------- Registered People
@lru_cache
def _document_store_for(backend: str, project_id: str, prefix: str) -> DocumentStore:
    if backend == "memory":
        return MemoryDocumentStore()
    from .repositories.firestore import FirestoreDocumentStore, make_client

    return FirestoreDocumentStore(make_client(project_id, prefix))


def get_document_store(settings: Annotated[Settings, Depends(get_settings)]) -> DocumentStore:
    return _document_store_for(settings.storage_backend, settings.firebase_project_id, settings.firestore_collection_prefix)


def get_people_service(
    store: Annotated[DocumentStore, Depends(get_document_store)],
    zones: Annotated[ZoneRepository, Depends(get_zone_repository)],
    incidents: Annotated[IncidentRepository, Depends(get_repository)],
) -> PeopleService:
    return PeopleService(store, zones, incidents)


# ---------------------------------------------------------------- the response loop
_response_state = ResponseState()


def get_response_state() -> ResponseState:
    """One per API process: the routes and the timer in main.py share it. Tests override this."""
    return _response_state


def get_response_service(
    incidents: Annotated[IncidentRepository, Depends(get_repository)],
    push: Annotated[PushService, Depends(get_push_service)],
    hub: Annotated[LiveHub, Depends(get_live_hub)],
    browsers: Annotated[BrowserRegistry, Depends(get_browser_registry)],
    previews: Annotated[PreviewStore, Depends(get_preview_store)],
    evidence: Annotated[EvidenceService, Depends(get_evidence_service)],
    sessions: Annotated[SessionRegistry, Depends(get_session_registry)],
    state: Annotated[ResponseState, Depends(get_response_state)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> ResponseService:
    return ResponseService(incidents, push, hub, browsers, previews, evidence, sessions, state, settings.escalation_seconds, settings.monitoring_stale_seconds)


def response_service_for(settings: Settings) -> ResponseService:
    """The same service outside a request, for the timer."""
    return get_response_service(
        get_repository(settings), get_push_service(get_push_repository(settings), get_push_sender(settings)), get_live_hub(), get_browser_registry(settings),
        get_preview_store(), get_evidence_service(get_evidence_repository(settings)), get_session_registry(settings), get_response_state(), settings)
