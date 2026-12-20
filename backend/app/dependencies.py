"""Wiring: which repositories and services the routes use. Tests override the repositories, stores and the live hub."""

from functools import lru_cache
from typing import Annotated

from fastapi import Depends

from .config import Settings, get_settings
from .repositories.base import EvidenceRepository, IncidentRepository, PushRepository, ZoneRepository
from .repositories.memory import MemoryEvidenceRepository, MemoryIncidentRepository, MemoryPushRepository, MemoryZoneRepository
from .services.evidence import EvidenceService
from .services.incidents import IncidentService
from .services.live import LiveHub
from .services.previews import PreviewStore
from .services.push import PushService, WebPushSender
from .services.zones import ZoneService


@lru_cache
def _repository_for(backend: str, project_id: str) -> IncidentRepository:
    if backend == "memory":
        return MemoryIncidentRepository()
    from .repositories.firestore import FirestoreIncidentRepository, make_client

    return FirestoreIncidentRepository(make_client(project_id))


def get_repository(settings: Annotated[Settings, Depends(get_settings)]) -> IncidentRepository:
    return _repository_for(settings.storage_backend, settings.firebase_project_id)


def get_incident_service(
    repo: Annotated[IncidentRepository, Depends(get_repository)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> IncidentService:
    return IncidentService(repo, max_future_skew_seconds=settings.max_future_skew_seconds)


@lru_cache
def _zone_repository_for(backend: str, project_id: str) -> ZoneRepository:
    if backend == "memory":
        return MemoryZoneRepository()
    from .repositories.firestore import FirestoreZoneRepository, make_client

    return FirestoreZoneRepository(make_client(project_id))


def get_zone_repository(settings: Annotated[Settings, Depends(get_settings)]) -> ZoneRepository:
    return _zone_repository_for(settings.storage_backend, settings.firebase_project_id)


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
def _evidence_repository_for(backend: str, project_id: str) -> EvidenceRepository:
    if backend == "memory":
        return MemoryEvidenceRepository()
    from .repositories.firestore import FirestoreEvidenceRepository, make_client

    return FirestoreEvidenceRepository(make_client(project_id))


def get_evidence_repository(settings: Annotated[Settings, Depends(get_settings)]) -> EvidenceRepository:
    return _evidence_repository_for(settings.storage_backend, settings.firebase_project_id)


def get_evidence_service(repo: Annotated[EvidenceRepository, Depends(get_evidence_repository)]) -> EvidenceService:
    return EvidenceService(repo)


@lru_cache
def _push_repository_for(backend: str, project_id: str) -> PushRepository:
    if backend == "memory":
        return MemoryPushRepository()
    from .repositories.firestore import FirestorePushRepository, make_client

    return FirestorePushRepository(make_client(project_id))


def get_push_repository(settings: Annotated[Settings, Depends(get_settings)]) -> PushRepository:
    return _push_repository_for(settings.storage_backend, settings.firebase_project_id)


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
