"""Storage interfaces for incidents and zones. Services depend on these, not on Firestore directly."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol

from ..browsers import BrowserRecord
from ..schemas.incidents import Incident, IncidentFilters
from ..schemas.push import StoredSubscription
from ..schemas.zones import ZoneV1

IngestOutcome = Literal["created", "merged", "duplicate"]

# Receives the stored incident (or None if new) and returns the incident to store.
ApplyEvent = Callable[[Incident | None], Incident]
# Receives the stored incident and returns the updated one.
Mutate = Callable[[Incident], Incident]


class InvalidCursor(Exception):
    pass


@dataclass(frozen=True)
class StoredEvidence:
    """An alert snapshot (JPEG) and where it came from."""

    camera_id: str
    image: bytes
    captured_at: datetime | None  # when the worker received the analysed frame (worker clock)
    stored_at: datetime
    # The browser owner whose monitoring session made it; None for the laptop worker and older snapshots, which no
    # browser can open in the app (they stay available to authorized database inspection).
    owner_id: str | None = None
    session_id: str | None = None


class EvidenceRepository(Protocol):
    def put(self, camera_id: str, event_id: str, item: StoredEvidence) -> bool:
        """Store once. Returns False (and keeps the stored image) if this event already has one."""
        ...

    def get(self, camera_id: str, event_id: str) -> StoredEvidence | None:
        """Any owner's snapshot: the service checks the owner. Never return this to a caller without that check."""
        ...


class BrowserRepository(Protocol):
    """Registered browser keys and their owners (see app/browsers.py)."""

    def get(self, browser_id: str) -> BrowserRecord | None: ...

    def create(self, record: BrowserRecord, recovery_hash: str) -> None:
        """A new browser with a new owner and that owner's recovery code hash."""
        ...

    def revoke(self, browser_id: str, at: datetime) -> None: ...

    def owner_for_recovery(self, recovery_hash: str) -> str | None: ...

    def move_owner(self, record: BrowserRecord, old_hash: str, new_hash: str, at: datetime) -> list[str]:
        """Atomically: revoke every active key of record.owner_id, store `record` (the new key), and replace the
        recovery code. Returns the revoked browser IDs. Raises KeyError if old_hash is no longer valid."""
        ...

    def add(self, record: BrowserRecord) -> None:
        """One more browser of an existing owner (it joined with an invite)."""
        ...

    def members(self, owner_id: str) -> list[BrowserRecord]:
        """Every browser of the owner, stopped ones included."""
        ...

    def describe(self, browser_id: str, label: str, role: str) -> None: ...

    def save_invite(self, code_hash: str, owner_id: str, expires_at: datetime) -> None: ...

    def take_invite(self, code_hash: str, now: datetime) -> str | None:
        """Atomically use up an invite: its owner, or None if it is unknown, already used or expired."""
        ...


@dataclass(frozen=True)
class MonitoringSession:
    """One GPU monitoring session started by a browser. Its ingest token (only the hash is stored) lets the GPU worker
    send events and snapshots that are stored as that browser owner's."""

    session_id: str
    owner_id: str
    token_hash: str
    created_at: datetime
    expires_at: datetime
    ended_at: datetime | None = None
    # Cameras that have sent at least one frame, so a restarted API still knows what should be arriving.
    cameras: tuple[str, ...] = ()


class SessionRepository(Protocol):
    def create(self, session: MonitoringSession) -> None: ...

    def get(self, session_id: str) -> MonitoringSession | None: ...

    def end(self, session_id: str, at: datetime) -> None:
        """Mark it ended (keeps the first end time)."""
        ...

    def add_camera(self, session_id: str, camera_id: str) -> None: ...

    def running(self, now: datetime) -> list[MonitoringSession]:
        """Sessions that have neither ended nor expired, of every owner. For the API itself, never for a caller."""
        ...


class IncidentRepository(Protocol):
    def ingest(self, incident_id: str, event_id: str, event_record: dict[str, Any], apply: ApplyEvent) -> tuple[Incident, IngestOutcome]:
        """Atomically record an event and create or update its incident.

        If event_id was already recorded for this incident, nothing is written and
        the outcome is "duplicate".
        """
        ...

    def get(self, incident_id: str, owner_id: str) -> Incident | None:
        """The incident only if it belongs to `owner_id`; None otherwise (exactly as if it did not exist)."""
        ...

    def list(self, owner_id: str, filters: IncidentFilters, limit: int, cursor: str | None) -> tuple[list[Incident], str | None]:
        """`owner_id`'s incidents only, newest first (occurred_at, then id). cursor is the id of the last item of the
        previous page, and must itself be one of owner_id's incidents."""
        ...

    def update(self, incident_id: str, owner_id: str, mutate: Mutate) -> Incident | None:
        """Atomically apply mutate to `owner_id`'s incident. Returns None if it does not exist or is someone else's."""
        ...

    def awaiting_answer(self) -> list[Incident]:
        """Incidents of every owner that still have an escalation deadline. For the API's own timer, never for a caller."""
        ...

    def ping(self) -> None:
        """Raise if storage is unreachable."""
        ...


class PushRepository(Protocol):
    """Browsers that asked for notifications, by subscription ID (a hash of the push endpoint). Each subscription has
    the browser owner it belongs to; notifications go only to the incident owner's subscriptions."""

    def save(self, key: str, sub: StoredSubscription) -> None: ...

    def get(self, key: str) -> StoredSubscription | None: ...

    def list(self) -> list[tuple[str, StoredSubscription]]: ...

    def delete(self, key: str) -> None:
        """Remove it if it exists."""
        ...


class DocumentStore(Protocol):
    """Small records of one browser owner (Registered People). Every call names the owner; there is no way to read
    across owners."""

    def get(self, owner_id: str, kind: str, doc_id: str) -> dict[str, Any] | None: ...

    def get_many(self, owner_id: str, kind: str, doc_ids: list[str]) -> dict[str, dict[str, Any]]: ...

    def find(self, owner_id: str, kind: str, field: str | None = None, value: Any = None) -> list[dict[str, Any]]:
        """All records of a kind, or those whose `field` equals `value`."""
        ...

    def create(self, owner_id: str, kind: str, doc_id: str, doc: dict[str, Any]) -> bool:
        """Store once. False (and the stored record stays) if it already exists."""
        ...

    def set(self, owner_id: str, kind: str, doc_id: str, doc: dict[str, Any]) -> None: ...

    def update(self, owner_id: str, kind: str, doc_id: str, apply: Callable[[dict[str, Any] | None], dict[str, Any]]) -> dict[str, Any]:
        """Atomically replace the record with apply(stored record or None)."""
        ...

    def delete(self, owner_id: str, kind: str, doc_id: str) -> None: ...


# ---------------------------------------------------------------- zones
SaveOutcome = Literal["created", "updated"]


class VersionConflict(Exception):
    """The saved version is not the next one. `current` is the stored version (0 = zone does not exist)."""

    def __init__(self, current: int) -> None:
        super().__init__(f"current version is {current}")
        self.current = current


class ZoneRepository(Protocol):
    """Zones belong to a browser owner's cameras (`owner_id`), or to no owner (None): the zones of the laptop
    worker, which reads them with the shared worker key. The same camera ID of two owners are two cameras."""

    def save(self, owner_id: str | None, zone: ZoneV1, saved_by: str, saved_at: datetime) -> SaveOutcome:
        """Atomically store `zone` as the current zone AND as an immutable copy of its version.

        zone.version must be 1 for a new zone, or exactly the stored version + 1 for an update;
        otherwise VersionConflict is raised and nothing is written.
        """
        ...

    def get(self, owner_id: str | None, camera_id: str, zone_id: str) -> ZoneV1 | None: ...

    def get_version(self, owner_id: str | None, camera_id: str, zone_id: str, version: int) -> ZoneV1 | None:
        """An earlier saved version, exactly as it was saved (used later for historical incidents)."""
        ...

    def list_current(self, owner_id: str | None, camera_id: str) -> list[ZoneV1]:
        """The current version of every zone on a camera (enabled or not), sorted by zone_id."""
        ...


# Stored alongside the zone; not part of the zone contract.
ZONE_META_FIELDS = ("saved_by", "saved_at")


def zone_document(zone: ZoneV1, saved_by: str, saved_at: datetime) -> dict[str, Any]:
    """The zone in its JSON form (points and captured_at come back exactly as saved) plus who saved it and when."""
    return {**zone.model_dump(mode="json"), "saved_by": saved_by, "saved_at": saved_at}


def zone_from_document(doc: dict[str, Any]) -> ZoneV1:
    return ZoneV1.model_validate({k: v for k, v in doc.items() if k not in ZONE_META_FIELDS})
