"""In-process storage for tests and quick experiments. Data is lost when the process stops."""

import threading
from collections.abc import Callable
from copy import deepcopy
from dataclasses import replace
from datetime import datetime
from typing import Any

from ..browsers import BrowserRecord
from ..schemas.incidents import Incident, IncidentFilters
from ..schemas.push import StoredSubscription
from ..schemas.zones import ZoneV1
from .base import (
    ApplyEvent,
    IngestOutcome,
    InvalidCursor,
    MonitoringSession,
    Mutate,
    SaveOutcome,
    StoredEvidence,
    VersionConflict,
    zone_document,
    zone_from_document,
)


class MemoryEvidenceRepository:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[tuple[str, str], StoredEvidence] = {}

    def put(self, camera_id: str, event_id: str, item: StoredEvidence) -> bool:
        with self._lock:
            if (camera_id, event_id) in self._items:
                return False
            self._items[(camera_id, event_id)] = item
            return True

    def get(self, camera_id: str, event_id: str) -> StoredEvidence | None:
        with self._lock:
            return self._items.get((camera_id, event_id))


class MemoryPushRepository:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, StoredSubscription] = {}

    def save(self, key: str, sub: StoredSubscription) -> None:
        with self._lock:
            self._items[key] = sub

    def get(self, key: str) -> StoredSubscription | None:
        with self._lock:
            return self._items.get(key)

    def list(self) -> list[tuple[str, StoredSubscription]]:
        with self._lock:
            return list(self._items.items())

    def delete(self, key: str) -> None:
        with self._lock:
            self._items.pop(key, None)


class MemoryBrowserRepository:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._browsers: dict[str, BrowserRecord] = {}
        self._recovery: dict[str, str] = {}  # recovery hash -> owner_id
        self._invites: dict[str, tuple[str, datetime]] = {}  # invite hash -> (owner_id, expires_at)

    def get(self, browser_id: str) -> BrowserRecord | None:
        with self._lock:
            return self._browsers.get(browser_id)

    def create(self, record: BrowserRecord, recovery_hash: str) -> None:
        with self._lock:
            self._browsers.setdefault(record.browser_id, record)
            self._recovery[recovery_hash] = record.owner_id

    def revoke(self, browser_id: str, at: datetime) -> None:
        with self._lock:
            b = self._browsers.get(browser_id)
            if b is not None and b.revoked_at is None:
                self._browsers[browser_id] = replace(b, revoked_at=at)

    def owner_for_recovery(self, recovery_hash: str) -> str | None:
        with self._lock:
            return self._recovery.get(recovery_hash)

    def move_owner(self, record: BrowserRecord, old_hash: str, new_hash: str, at: datetime) -> list[str]:
        with self._lock:
            if self._recovery.get(old_hash) != record.owner_id:
                raise KeyError("recovery code already used")
            revoked = [b.browser_id for b in self._browsers.values()
                       if b.owner_id == record.owner_id and b.revoked_at is None and b.browser_id != record.browser_id]
            for bid in revoked:
                self._browsers[bid] = replace(self._browsers[bid], revoked_at=at)
            self._browsers[record.browser_id] = record
            del self._recovery[old_hash]
            self._recovery[new_hash] = record.owner_id
            return revoked

    def add(self, record: BrowserRecord) -> None:
        with self._lock:
            self._browsers.setdefault(record.browser_id, record)

    def members(self, owner_id: str) -> list[BrowserRecord]:
        with self._lock:
            return [b for b in self._browsers.values() if b.owner_id == owner_id]

    def describe(self, browser_id: str, label: str, role: str) -> None:
        with self._lock:
            if browser_id in self._browsers:
                self._browsers[browser_id] = replace(self._browsers[browser_id], label=label, role=role)

    def save_invite(self, code_hash: str, owner_id: str, expires_at: datetime) -> None:
        with self._lock:
            self._invites[code_hash] = (owner_id, expires_at)

    def take_invite(self, code_hash: str, now: datetime) -> str | None:
        with self._lock:
            owner_id, expires_at = self._invites.pop(code_hash, (None, now))
            return owner_id if owner_id is not None and now < expires_at else None


class MemorySessionRepository:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, MonitoringSession] = {}

    def create(self, session: MonitoringSession) -> None:
        with self._lock:
            self._items[session.session_id] = session

    def get(self, session_id: str) -> MonitoringSession | None:
        with self._lock:
            return self._items.get(session_id)

    def end(self, session_id: str, at: datetime) -> None:
        with self._lock:
            s = self._items.get(session_id)
            if s is not None and s.ended_at is None:
                self._items[session_id] = replace(s, ended_at=at)

    def add_camera(self, session_id: str, camera_id: str) -> None:
        with self._lock:
            s = self._items.get(session_id)
            if s is not None and camera_id not in s.cameras:
                self._items[session_id] = replace(s, cameras=(*s.cameras, camera_id))

    def running(self, now: datetime) -> list[MonitoringSession]:
        with self._lock:
            return [s for s in self._items.values() if s.ended_at is None and s.expires_at > now]


class MemoryDocumentStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._docs: dict[tuple[str, str], dict[str, dict[str, Any]]] = {}

    def get(self, owner_id: str, kind: str, doc_id: str) -> dict[str, Any] | None:
        return self.get_many(owner_id, kind, [doc_id]).get(doc_id)

    def get_many(self, owner_id: str, kind: str, doc_ids: list[str]) -> dict[str, dict[str, Any]]:
        with self._lock:
            docs = self._docs.get((owner_id, kind), {})
            return {i: deepcopy(docs[i]) for i in doc_ids if i in docs}

    def find(self, owner_id: str, kind: str, field: str | None = None, value: Any = None) -> list[dict[str, Any]]:
        with self._lock:
            return [deepcopy(d) for d in self._docs.get((owner_id, kind), {}).values() if field is None or d.get(field) == value]

    def create(self, owner_id: str, kind: str, doc_id: str, doc: dict[str, Any]) -> bool:
        with self._lock:
            docs = self._docs.setdefault((owner_id, kind), {})
            if doc_id in docs:
                return False
            docs[doc_id] = deepcopy(doc)
            return True

    def set(self, owner_id: str, kind: str, doc_id: str, doc: dict[str, Any]) -> None:
        with self._lock:
            self._docs.setdefault((owner_id, kind), {})[doc_id] = deepcopy(doc)

    def update(self, owner_id: str, kind: str, doc_id: str, apply: Callable[[dict[str, Any] | None], dict[str, Any]]) -> dict[str, Any]:
        with self._lock:
            docs = self._docs.setdefault((owner_id, kind), {})
            docs[doc_id] = deepcopy(apply(deepcopy(docs.get(doc_id))))
            return deepcopy(docs[doc_id])

    def delete(self, owner_id: str, kind: str, doc_id: str) -> None:
        with self._lock:
            self._docs.get((owner_id, kind), {}).pop(doc_id, None)


def _matches(i: Incident, owner_id: str, f: IncidentFilters) -> bool:
    return (
        i.owner_id is not None
        and i.owner_id == owner_id
        and (f.status is None or i.status == f.status)
        and (f.camera_id is None or i.camera_id == f.camera_id)
        and (f.event_type is None or i.event_type == f.event_type)
        and (f.occurred_from is None or i.occurred_at >= f.occurred_from)
        and (f.occurred_to is None or i.occurred_at <= f.occurred_to)
    )


def _owned(i: Incident | None, owner_id: str) -> Incident | None:
    return i if i is not None and i.owner_id is not None and i.owner_id == owner_id else None


class MemoryIncidentRepository:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._incidents: dict[str, Incident] = {}
        self._events: dict[str, dict[str, dict[str, Any]]] = {}

    def ingest(self, incident_id: str, event_id: str, event_record: dict[str, Any], apply: ApplyEvent) -> tuple[Incident, IngestOutcome]:
        with self._lock:
            existing = self._incidents.get(incident_id)
            seen = self._events.setdefault(incident_id, {})
            if existing is not None and event_id in seen:
                return existing, "duplicate"
            updated = apply(existing)
            self._incidents[incident_id] = updated
            seen[event_id] = dict(event_record)
            return updated, ("created" if existing is None else "merged")

    def get(self, incident_id: str, owner_id: str) -> Incident | None:
        with self._lock:
            return _owned(self._incidents.get(incident_id), owner_id)

    def get_any(self, incident_id: str) -> Incident | None:
        """Test helper: an incident whatever its owner."""
        with self._lock:
            return self._incidents.get(incident_id)

    def list(self, owner_id: str, filters: IncidentFilters, limit: int, cursor: str | None) -> tuple[list[Incident], str | None]:
        with self._lock:
            rows = sorted((i for i in self._incidents.values() if _matches(i, owner_id, filters)), key=lambda i: (i.occurred_at, i.id), reverse=True)
        start = 0
        if cursor is not None:
            ids = [i.id for i in rows]
            if cursor not in ids:
                raise InvalidCursor(cursor)
            start = ids.index(cursor) + 1
        page = rows[start : start + limit]
        has_more = len(rows) > start + limit
        return page, (page[-1].id if has_more and page else None)

    def update(self, incident_id: str, owner_id: str, mutate: Mutate) -> Incident | None:
        with self._lock:
            current = _owned(self._incidents.get(incident_id), owner_id)
            if current is None:
                return None
            updated = mutate(current)
            self._incidents[incident_id] = updated
            return updated

    def awaiting_answer(self) -> list[Incident]:
        with self._lock:
            return [i for i in self._incidents.values() if i.escalate_at is not None and i.owner_id is not None]

    def ping(self) -> None:
        return None


class MemoryZoneRepository:
    """In-process zone storage for tests and quick experiments. Same rules as the Firestore version."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._current: dict[tuple[str | None, str, str], dict[str, Any]] = {}
        self._versions: dict[tuple[str | None, str, str, int], dict[str, Any]] = {}

    def save(self, owner_id: str | None, zone: ZoneV1, saved_by: str, saved_at: datetime) -> SaveOutcome:
        key = (owner_id, zone.camera_id, zone.zone_id)
        with self._lock:
            current = self._current.get(key)
            stored = current["version"] if current else 0
            if zone.version != stored + 1 or (*key, zone.version) in self._versions:
                raise VersionConflict(stored)
            doc = zone_document(zone, saved_by, saved_at)
            self._current[key] = doc
            self._versions[(*key, zone.version)] = dict(doc)
            return "created" if stored == 0 else "updated"

    def get(self, owner_id: str | None, camera_id: str, zone_id: str) -> ZoneV1 | None:
        with self._lock:
            doc = self._current.get((owner_id, camera_id, zone_id))
        return zone_from_document(doc) if doc else None

    def get_version(self, owner_id: str | None, camera_id: str, zone_id: str, version: int) -> ZoneV1 | None:
        with self._lock:
            doc = self._versions.get((owner_id, camera_id, zone_id, version))
        return zone_from_document(doc) if doc else None

    def list_current(self, owner_id: str | None, camera_id: str) -> list[ZoneV1]:
        with self._lock:
            docs = [d for (own, cam, _), d in sorted(self._current.items(), key=lambda kv: (kv[0][1], kv[0][2]))
                    if own == owner_id and cam == camera_id]
        return [zone_from_document(d) for d in docs]
