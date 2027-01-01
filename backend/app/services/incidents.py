"""Incident business rules: turning vision events into incidents, listing, acknowledging."""

import base64
import binascii
import hashlib
import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from ..errors import ApiError
from ..repositories.base import IncidentRepository, InvalidCursor
from ..schemas.events import IngestResult, VisionEventV1, WeaponEventV2
from ..schemas.incidents import Incident, IncidentFilters, IncidentList, ReviewOutcome

MAX_EVIDENCE_PER_INCIDENT = 20
INCIDENT_ID_RE = re.compile(r"^inc_[0-9a-f]{24}$")


def utcnow() -> datetime:
    return datetime.now(UTC)


def incident_id_for(idempotency_key: str, owner_id: str | None = None) -> str:
    """Same idempotency key -> same incident document, so retries and repeated frames converge. A browser owner's
    keys are hashed together with the owner, so two owners never share (or overwrite) an incident."""
    material = idempotency_key if owner_id is None else f"{owner_id}\n{idempotency_key}"
    return "inc_" + hashlib.sha256(material.encode("utf-8")).hexdigest()[:24]


def encode_cursor(incident_id: str | None) -> str | None:
    return base64.urlsafe_b64encode(incident_id.encode()).decode().rstrip("=") if incident_id else None


def decode_cursor(cursor: str | None) -> str | None:
    if cursor is None:
        return None
    try:
        value = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
    except (binascii.Error, UnicodeDecodeError, ValueError):
        raise ApiError(400, "invalid_cursor", "The pagination cursor is not valid.") from None
    if not INCIDENT_ID_RE.match(value):
        raise ApiError(400, "invalid_cursor", "The pagination cursor is not valid.")
    return value


class IncidentService:
    def __init__(self, repo: IncidentRepository, max_future_skew_seconds: int = 300, clock: Callable[[], datetime] = utcnow) -> None:
        self._repo = repo
        self._skew = timedelta(seconds=max_future_skew_seconds)
        self._clock = clock

    def ingest(self, event: VisionEventV1 | WeaponEventV2, owner_id: str | None = None, session_id: str | None = None) -> IngestResult:
        return self.ingest_with_incident(event, owner_id, session_id)[0]

    def ingest_with_incident(self, event: VisionEventV1 | WeaponEventV2, owner_id: str | None = None, session_id: str | None = None) -> tuple[IngestResult, Incident]:
        """Like ingest(), and also returns the stored incident (so it can be pushed to dashboards without a re-read).
        `owner_id` and `session_id` come from the sender's credential (a session ingest token), never from the event.

        A restricted-zone entry (v1) belongs to a zone and a tracked person. A possible weapon (v2) belongs to the whole
        picture: the worker gives every occurrence (the same class seen in about the same place in nearby frames) one
        idempotency key, so repeated sightings of it merge into one incident instead of raising new alerts."""
        weapon = isinstance(event, WeaponEventV2)
        zone_id = None if weapon else event.zone_id
        track_id = None if weapon else event.track_id
        weapon_class = event.weapon_class if weapon else None
        now = self._clock()
        occurred = event.occurred_at.astimezone(UTC)
        if occurred > now + self._skew:
            raise ApiError(422, "event_in_future", "occurred_at is too far in the future; check the worker clock.")
        incident_id = incident_id_for(event.idempotency_key, owner_id)
        evidence = event.evidence.model_copy(update={"captured_at": event.evidence.captured_at.astimezone(UTC) if event.evidence.captured_at else None}) if event.evidence else None

        def apply(existing: Incident | None) -> Incident:
            if existing is None:
                return Incident(
                    id=incident_id, event_type=event.event_type, camera_id=event.camera_id, zone_id=zone_id,
                    track_id=track_id, weapon_class=weapon_class, detection_score=event.detection_score, occurred_at=occurred,
                    last_event_at=occurred, event_count=1, first_event_id=str(event.event_id),
                    evidence=[evidence] if evidence else [], created_at=now, updated_at=now,
                    owner_id=owner_id, session_id=session_id,
                )
            if existing.owner_id != owner_id or (existing.event_type, existing.camera_id, existing.zone_id, existing.track_id, existing.weapon_class) != (event.event_type, event.camera_id, zone_id, track_id, weapon_class):
                raise ApiError(409, "idempotency_key_conflict", "This idempotency_key already belongs to a different camera, zone, track, weapon class or event type.")
            refs = list(existing.evidence)
            if evidence and all(r.uri != evidence.uri for r in refs) and len(refs) < MAX_EVIDENCE_PER_INCIDENT:
                refs.append(evidence)
            return existing.model_copy(update={
                "event_count": existing.event_count + 1,
                "occurred_at": min(existing.occurred_at, occurred),
                "last_event_at": max(existing.last_event_at, occurred),
                "detection_score": max(existing.detection_score, event.detection_score),
                "evidence": refs,
                "updated_at": now,
            })

        record = {
            "event_id": str(event.event_id),
            "occurred_at": occurred,
            "detection_score": event.detection_score,
            "evidence_uri": evidence.uri if evidence else None,
            "received_at": now,
        }
        incident, outcome = self._repo.ingest(incident_id, str(event.event_id), record, apply)
        return IngestResult(incident_id=incident.id, outcome=outcome, received_at=now), incident

    def list(self, owner_id: str, filters: IncidentFilters, limit: int, cursor: str | None) -> IncidentList:
        if filters.occurred_from and filters.occurred_to and filters.occurred_from > filters.occurred_to:
            raise ApiError(400, "invalid_range", "occurred_from must be earlier than occurred_to.")
        try:
            items, last_id = self._repo.list(owner_id, filters, limit, decode_cursor(cursor))
        except InvalidCursor:
            raise ApiError(400, "invalid_cursor", "The pagination cursor is not valid.") from None
        return IncidentList(items=items, next_cursor=encode_cursor(last_id))

    def get(self, incident_id: str, owner_id: str) -> Incident:
        """Another owner's incident is "not found", exactly like one that does not exist."""
        incident = self._repo.get(incident_id, owner_id) if INCIDENT_ID_RE.match(incident_id) else None
        if incident is None:
            raise ApiError(404, "incident_not_found", "Incident not found.")
        return incident

    def review(self, incident_id: str, owner_id: str, user_id: str, outcome: ReviewOutcome) -> Incident:
        """Record the operator's answer: confirmed (it is what the detector said), false_alert, or uncertain.
        It changes nothing else: the incident stays open until acknowledged, and nothing is enforced automatically."""
        if not INCIDENT_ID_RE.match(incident_id):
            raise ApiError(404, "incident_not_found", "Incident not found.")
        now = self._clock()

        def mutate(current: Incident) -> Incident:
            if outcome == "unreviewed":
                return current.model_copy(update={"review_outcome": "unreviewed", "reviewed_at": None, "reviewed_by": None, "updated_at": now})
            return current.model_copy(update={"review_outcome": outcome, "reviewed_at": now, "reviewed_by": user_id, "updated_at": now})

        updated = self._repo.update(incident_id, owner_id, mutate)
        if updated is None:
            raise ApiError(404, "incident_not_found", "Incident not found.")
        return updated

    def acknowledge(self, incident_id: str, owner_id: str, user_id: str, note: str | None) -> Incident:
        if not INCIDENT_ID_RE.match(incident_id):
            raise ApiError(404, "incident_not_found", "Incident not found.")
        now = self._clock()

        def mutate(current: Incident) -> Incident:
            if current.status == "acknowledged":
                return current  # Repeating the request is harmless; the first acknowledgement is kept.
            return current.model_copy(update={
                "status": "acknowledged", "acknowledged_at": now, "acknowledged_by": user_id,
                "acknowledgement_note": (note or "").strip() or None, "updated_at": now,
            })

        updated = self._repo.update(incident_id, owner_id, mutate)
        if updated is None:
            raise ApiError(404, "incident_not_found", "Incident not found.")
        return updated
