"""Cloud Firestore storage (works against the Firestore emulator when FIRESTORE_EMULATOR_HOST is set).

Layout:
  incidents/{incident_id}                   incident metadata and evidence references only
  incidents/{incident_id}/events/{event_id} one small record per accepted worker event (for duplicate detection)
  evidence/{camera_id}__{event_id}          the alert snapshot (JPEG) that an incident's evidence reference points to
  push_subscriptions/{sha256 of endpoint}   a browser that asked for notifications
  browsers/{browser_id}                     a registered browser key and the owner whose data it may see
  browser_recovery/{sha256 of code}         an owner's current recovery code (hash only)
  browser_invites/{sha256 of code}          a single-use, ten-minute code to join an owner's team (hash only)
  monitoring_sessions/{session_id}          a GPU session: its owner and the hash of its ingest token
  browser_owners/{owner_id}/...             that owner's zones and Registered People records (people, cards,
                                            permissions, people_pilot, checkins, incident_identity, people_audit)
With FIRESTORE_COLLECTION_PREFIX every top-level name above starts with that prefix.

Incidents, snapshots and zones carry `owner_id` (the browser owner). Every read here filters on it, so another
owner's record is never returned. Records without an owner (the laptop worker, older data) are returned to no one.
"""


import os
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from google.api_core.exceptions import AlreadyExists, NotFound
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from google.cloud.firestore_v1.base_query import FieldFilter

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

INCIDENTS = "incidents"
EVENTS = "events"


class PrefixedClient(firestore.Client):
    """Every top-level collection name starts with a prefix, so a staging server shares nothing with another server on
    the same Firebase project."""

    prefix = ""

    def collection(self, *path: str):
        # The library also calls this for subcollections, with the full path (which already has the prefix).
        return super().collection(self.prefix + path[0]) if self.prefix and len(path) == 1 else super().collection(*path)


def make_client(project_id: str, prefix: str = "") -> firestore.Client:
    client = _client(project_id)
    client.prefix = prefix
    return client


def _client(project_id: str) -> PrefixedClient:
    if os.environ.get("FIRESTORE_EMULATOR_HOST"):
        # The emulator accepts any credentials; avoid needing a service account locally.
        return PrefixedClient(project=project_id, credentials=AnonymousCredentials())
    # Production: Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS or the host's identity).
    return PrefixedClient(project=project_id)


def _to_doc(incident: Incident) -> dict[str, Any]:
    return incident.model_dump(mode="python", exclude={"id"})


def _from_snap(snap: firestore.DocumentSnapshot) -> Incident:
    return Incident(id=snap.id, **(snap.to_dict() or {}))


def _owned(snap: firestore.DocumentSnapshot, owner_id: str) -> Incident | None:
    """The incident only if it exists and belongs to owner_id (never one without an owner)."""
    if not snap.exists:
        return None
    owner = (snap.to_dict() or {}).get("owner_id")
    return _from_snap(snap) if owner is not None and owner == owner_id else None


class FirestoreIncidentRepository:
    def __init__(self, client: firestore.Client) -> None:
        self._db = client
        self._col = client.collection(INCIDENTS)

    def ingest(self, incident_id: str, event_id: str, event_record: dict[str, Any], apply: ApplyEvent) -> tuple[Incident, IngestOutcome]:
        inc_ref = self._col.document(incident_id)
        ev_ref = inc_ref.collection(EVENTS).document(event_id)

        @firestore.transactional
        def run(txn: firestore.Transaction) -> tuple[Incident, IngestOutcome]:
            inc_snap = inc_ref.get(transaction=txn)
            ev_snap = ev_ref.get(transaction=txn)
            existing = _from_snap(inc_snap) if inc_snap.exists else None
            if existing is not None and ev_snap.exists:
                return existing, "duplicate"
            updated = apply(existing)
            txn.set(inc_ref, _to_doc(updated))
            txn.set(ev_ref, event_record)
            return updated, ("created" if existing is None else "merged")

        return run(self._db.transaction())

    def get(self, incident_id: str, owner_id: str) -> Incident | None:
        snap = self._col.document(incident_id).get()
        return _owned(snap, owner_id)

    def list(self, owner_id: str, filters: IncidentFilters, limit: int, cursor: str | None) -> tuple[list[Incident], str | None]:
        q: Any = self._col.where(filter=FieldFilter("owner_id", "==", owner_id))
        if filters.status:
            q = q.where(filter=FieldFilter("status", "==", filters.status))
        if filters.camera_id:
            q = q.where(filter=FieldFilter("camera_id", "==", filters.camera_id))
        if filters.event_type:
            q = q.where(filter=FieldFilter("event_type", "==", filters.event_type))
        if filters.occurred_from:
            q = q.where(filter=FieldFilter("occurred_at", ">=", filters.occurred_from))
        if filters.occurred_to:
            q = q.where(filter=FieldFilter("occurred_at", "<=", filters.occurred_to))
        q = q.order_by("occurred_at", direction=firestore.Query.DESCENDING).order_by("__name__", direction=firestore.Query.DESCENDING)
        if cursor is not None:
            cur = self._col.document(cursor).get()
            if _owned(cur, owner_id) is None:
                raise InvalidCursor(cursor)
            q = q.start_after(cur)
        snaps = list(q.limit(limit + 1).stream())
        items = [_from_snap(s) for s in snaps[:limit]]
        return items, (items[-1].id if len(snaps) > limit and items else None)

    def update(self, incident_id: str, owner_id: str, mutate: Mutate) -> Incident | None:
        ref = self._col.document(incident_id)

        @firestore.transactional
        def run(txn: firestore.Transaction) -> Incident | None:
            current = _owned(ref.get(transaction=txn), owner_id)
            if current is None:
                return None
            updated = mutate(current)
            txn.set(ref, _to_doc(updated))
            return updated

        try:
            return run(self._db.transaction())
        except NotFound:
            return None

    def awaiting_answer(self) -> list[Incident]:
        # A range filter matches only documents where the field is a date, so answered and older incidents are not read.
        # One field, so Firestore's automatic index is enough.
        q = self._col.where(filter=FieldFilter("escalate_at", ">", datetime(2000, 1, 1, tzinfo=UTC)))
        return [i for i in map(_from_snap, q.stream()) if i.owner_id is not None]

    def ping(self) -> None:
        # Cheap read; raises if the database or emulator is unreachable.
        next(iter(self._col.limit(1).stream()), None)


# ---------------------------------------------------------------- alert evidence
EVIDENCE = "evidence"


class FirestoreEvidenceRepository:
    """Alert snapshots, one small document each: evidence/{camera_id}__{event_id} (JPEG bytes + metadata).
    A 640-px JPEG is well under Firestore's 1 MiB document limit, and Spark (free) projects have no Cloud Storage."""

    def __init__(self, client: firestore.Client) -> None:
        self._col = client.collection(EVIDENCE)

    def put(self, camera_id: str, event_id: str, item: StoredEvidence) -> bool:
        try:
            self._col.document(f"{camera_id}__{event_id}").create({
                "camera_id": item.camera_id, "event_id": event_id, "image": item.image,
                "captured_at": item.captured_at, "stored_at": item.stored_at,
                "owner_id": item.owner_id, "session_id": item.session_id,
            })
        except AlreadyExists:
            return False
        return True

    def get(self, camera_id: str, event_id: str) -> StoredEvidence | None:
        snap = self._col.document(f"{camera_id}__{event_id}").get()
        if not snap.exists:
            return None
        d = snap.to_dict() or {}
        return StoredEvidence(d["camera_id"], bytes(d["image"]), d.get("captured_at"), d["stored_at"], d.get("owner_id"), d.get("session_id"))


# ---------------------------------------------------------------- notifications
PUSH_SUBSCRIPTIONS = "push_subscriptions"


class FirestorePushRepository:
    def __init__(self, client: firestore.Client) -> None:
        self._col = client.collection(PUSH_SUBSCRIPTIONS)

    def save(self, key: str, sub: StoredSubscription) -> None:
        self._col.document(key).set(sub.model_dump(mode="python"))

    def get(self, key: str) -> StoredSubscription | None:
        snap = self._col.document(key).get()
        return StoredSubscription.model_validate(snap.to_dict()) if snap.exists else None

    def list(self) -> list[tuple[str, StoredSubscription]]:
        return [(s.id, StoredSubscription.model_validate(s.to_dict())) for s in self._col.stream()]

    def delete(self, key: str) -> None:
        self._col.document(key).delete()


# ---------------------------------------------------------------- zones
CAMERAS = "cameras"
OWNERS = "browser_owners"
ZONES = "zones"
VERSIONS = "versions"


class FirestoreZoneRepository:
    """Zones in Firestore.

    Layout (the laptop worker's zones, no owner):
      cameras/{camera_id}/zones/{zone_id}                      the current version
      cameras/{camera_id}/zones/{zone_id}/versions/{version}   immutable copy of every saved version
    A browser owner's zones are the same layout under browser_owners/{owner_id}/.
    """

    def __init__(self, client: firestore.Client) -> None:
        self._db = client

    def _camera_ref(self, owner_id: str | None, camera_id: str):
        root = self._db if owner_id is None else self._db.collection(OWNERS).document(owner_id)
        return root.collection(CAMERAS).document(camera_id)

    def _zone_ref(self, owner_id: str | None, camera_id: str, zone_id: str):
        return self._camera_ref(owner_id, camera_id).collection(ZONES).document(zone_id)

    def save(self, owner_id: str | None, zone: ZoneV1, saved_by: str, saved_at: datetime) -> SaveOutcome:
        cur_ref = self._zone_ref(owner_id, zone.camera_id, zone.zone_id)
        ver_ref = cur_ref.collection(VERSIONS).document(str(zone.version))

        @firestore.transactional
        def run(txn: firestore.Transaction) -> SaveOutcome:
            cur = cur_ref.get(transaction=txn)
            ver = ver_ref.get(transaction=txn)
            stored = int((cur.to_dict() or {}).get("version", 0)) if cur.exists else 0
            if zone.version != stored + 1 or ver.exists:
                raise VersionConflict(stored)
            doc = zone_document(zone, saved_by, saved_at)
            txn.set(cur_ref, doc)
            txn.create(ver_ref, doc)  # create() fails if the version document already exists: versions are never overwritten
            return "created" if stored == 0 else "updated"

        return run(self._db.transaction())

    def get(self, owner_id: str | None, camera_id: str, zone_id: str) -> ZoneV1 | None:
        snap = self._zone_ref(owner_id, camera_id, zone_id).get()
        return zone_from_document(snap.to_dict()) if snap.exists else None

    def get_version(self, owner_id: str | None, camera_id: str, zone_id: str, version: int) -> ZoneV1 | None:
        snap = self._zone_ref(owner_id, camera_id, zone_id).collection(VERSIONS).document(str(version)).get()
        return zone_from_document(snap.to_dict()) if snap.exists else None

    def list_current(self, owner_id: str | None, camera_id: str) -> list[ZoneV1]:
        # Only the current documents: version copies live one level deeper, in each zone's `versions` subcollection.
        snaps = self._camera_ref(owner_id, camera_id).collection(ZONES).stream()
        return sorted((zone_from_document(s.to_dict()) for s in snaps), key=lambda z: z.zone_id)


# ---------------------------------------------------------------- browser keys and monitoring sessions
BROWSERS = "browsers"
RECOVERY = "browser_recovery"
INVITES = "browser_invites"
SESSIONS = "monitoring_sessions"


def _browser_doc(r: BrowserRecord) -> dict[str, Any]:
    return {"owner_id": r.owner_id, "public_key": r.public_key, "created_at": r.created_at, "revoked_at": r.revoked_at, "label": r.label, "role": r.role}


def _browser_from(snap: firestore.DocumentSnapshot) -> BrowserRecord:
    d = snap.to_dict() or {}
    return BrowserRecord(snap.id, d["owner_id"], dict(d["public_key"]), d["created_at"], d.get("revoked_at"), d.get("label", ""), d.get("role", "responder"))


class FirestoreBrowserRepository:
    def __init__(self, client: firestore.Client) -> None:
        self._db = client
        self._col = client.collection(BROWSERS)
        self._rec = client.collection(RECOVERY)
        self._inv = client.collection(INVITES)

    def get(self, browser_id: str) -> BrowserRecord | None:
        snap = self._col.document(browser_id).get()
        return _browser_from(snap) if snap.exists else None

    def create(self, record: BrowserRecord, recovery_hash: str) -> None:
        batch = self._db.batch()
        batch.create(self._col.document(record.browser_id), _browser_doc(record))
        batch.create(self._rec.document(recovery_hash), {"owner_id": record.owner_id, "created_at": record.created_at})
        batch.commit()

    def revoke(self, browser_id: str, at: datetime) -> None:
        ref = self._col.document(browser_id)
        snap = ref.get()
        if snap.exists and (snap.to_dict() or {}).get("revoked_at") is None:
            ref.update({"revoked_at": at})

    def owner_for_recovery(self, recovery_hash: str) -> str | None:
        snap = self._rec.document(recovery_hash).get()
        return (snap.to_dict() or {}).get("owner_id") if snap.exists else None

    def move_owner(self, record: BrowserRecord, old_hash: str, new_hash: str, at: datetime) -> list[str]:
        old_ref, new_ref = self._rec.document(old_hash), self._rec.document(new_hash)
        others = self._col.where(filter=FieldFilter("owner_id", "==", record.owner_id))

        @firestore.transactional
        def run(txn: firestore.Transaction) -> list[str]:
            old = old_ref.get(transaction=txn)
            if not old.exists or (old.to_dict() or {}).get("owner_id") != record.owner_id:
                raise KeyError("recovery code already used")
            revoked = [s.id for s in others.stream(transaction=txn)
                       if s.id != record.browser_id and (s.to_dict() or {}).get("revoked_at") is None]
            for bid in revoked:
                txn.update(self._col.document(bid), {"revoked_at": at})
            txn.set(self._col.document(record.browser_id), _browser_doc(record))
            txn.delete(old_ref)
            txn.set(new_ref, {"owner_id": record.owner_id, "created_at": at})
            return revoked

        return run(self._db.transaction())

    def add(self, record: BrowserRecord) -> None:
        self._col.document(record.browser_id).create(_browser_doc(record))

    def members(self, owner_id: str) -> list[BrowserRecord]:
        return [_browser_from(s) for s in self._col.where(filter=FieldFilter("owner_id", "==", owner_id)).stream()]

    def describe(self, browser_id: str, label: str, role: str) -> None:
        self._col.document(browser_id).update({"label": label, "role": role})

    def save_invite(self, code_hash: str, owner_id: str, expires_at: datetime) -> None:
        self._inv.document(code_hash).set({"owner_id": owner_id, "expires_at": expires_at})

    def take_invite(self, code_hash: str, now: datetime) -> str | None:
        ref = self._inv.document(code_hash)

        @firestore.transactional
        def run(txn: firestore.Transaction) -> str | None:
            snap = ref.get(transaction=txn)
            if not snap.exists:
                return None
            txn.delete(ref)
            d = snap.to_dict() or {}
            return d["owner_id"] if now < d["expires_at"] else None

        return run(self._db.transaction())


def _session_from(snap: firestore.DocumentSnapshot) -> MonitoringSession:
    d = snap.to_dict() or {}
    return MonitoringSession(snap.id, d["owner_id"], d["token_hash"], d["created_at"], d["expires_at"], d.get("ended_at"), tuple(d.get("cameras", ())))


class FirestoreSessionRepository:
    def __init__(self, client: firestore.Client) -> None:
        self._col = client.collection(SESSIONS)

    def create(self, session: MonitoringSession) -> None:
        self._col.document(session.session_id).create({
            "owner_id": session.owner_id, "token_hash": session.token_hash, "created_at": session.created_at,
            "expires_at": session.expires_at, "ended_at": session.ended_at, "cameras": list(session.cameras),
        })

    def get(self, session_id: str) -> MonitoringSession | None:
        snap = self._col.document(session_id).get()
        if not snap.exists:
            return None
        return _session_from(snap)

    def end(self, session_id: str, at: datetime) -> None:
        ref = self._col.document(session_id)
        snap = ref.get()
        if snap.exists and (snap.to_dict() or {}).get("ended_at") is None:
            ref.update({"ended_at": at})

    def add_camera(self, session_id: str, camera_id: str) -> None:
        self._col.document(session_id).update({"cameras": firestore.ArrayUnion([camera_id])})

    def running(self, now: datetime) -> list[MonitoringSession]:
        found = map(_session_from, self._col.where(filter=FieldFilter("expires_at", ">", now)).stream())
        return [s for s in found if s.ended_at is None]


# ---------------------------------------------------------------- Registered People
class FirestoreDocumentStore:
    """browser_owners/{owner_id}/{kind}/{doc_id}. Queries use one field only, which Firestore indexes by itself."""

    def __init__(self, client: firestore.Client) -> None:
        self._db = client

    def _col(self, owner_id: str, kind: str):
        return self._db.collection(OWNERS).document(owner_id).collection(kind)

    def get(self, owner_id: str, kind: str, doc_id: str) -> dict[str, Any] | None:
        snap = self._col(owner_id, kind).document(doc_id).get()
        return snap.to_dict() if snap.exists else None

    def get_many(self, owner_id: str, kind: str, doc_ids: list[str]) -> dict[str, dict[str, Any]]:
        col = self._col(owner_id, kind)
        return {s.id: s.to_dict() for s in self._db.get_all([col.document(i) for i in doc_ids]) if s.exists} if doc_ids else {}

    def find(self, owner_id: str, kind: str, field: str | None = None, value: Any = None) -> list[dict[str, Any]]:
        q: Any = self._col(owner_id, kind)
        if field is not None:
            q = q.where(filter=FieldFilter(field, "==", value))
        return [s.to_dict() for s in q.stream()]

    def create(self, owner_id: str, kind: str, doc_id: str, doc: dict[str, Any]) -> bool:
        try:
            self._col(owner_id, kind).document(doc_id).create(doc)
        except AlreadyExists:
            return False
        return True

    def set(self, owner_id: str, kind: str, doc_id: str, doc: dict[str, Any]) -> None:
        self._col(owner_id, kind).document(doc_id).set(doc)

    def update(self, owner_id: str, kind: str, doc_id: str, apply: Callable[[dict[str, Any] | None], dict[str, Any]]) -> dict[str, Any]:
        ref = self._col(owner_id, kind).document(doc_id)

        @firestore.transactional
        def run(txn: firestore.Transaction) -> dict[str, Any]:
            snap = ref.get(transaction=txn)
            doc = apply(snap.to_dict() if snap.exists else None)
            txn.set(ref, doc)
            return doc

        return run(self._db.transaction())

    def delete(self, owner_id: str, kind: str, doc_id: str) -> None:
        self._col(owner_id, kind).document(doc_id).delete()
