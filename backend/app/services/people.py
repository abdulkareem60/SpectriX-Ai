"""Registered People rules: registration with consent, cards, permissions, check-ins and the note on an entry.

Everything belongs to one browser owner, like zones: a person registered in one browser is unknown in every other.
Nothing here can stop, change or remove an incident. If any part fails, the incident stays as it is and shows
"Not confirmed".
"""

import hashlib
import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from ..errors import ApiError
from ..repositories.base import DocumentStore, IncidentRepository, ZoneRepository
from ..schemas.people import (
    CARD_PREFIX,
    Card,
    CheckinReport,
    EntryNote,
    EntryReport,
    IncidentIdentity,
    Permission,
    PermissionCreate,
    PermissionResult,
    Person,
    PersonCreate,
    PersonDetail,
    Pilot,
    PilotSave,
    Review,
    Verdict,
    WorkerCheckinPoint,
)
from .incidents import INCIDENT_ID_RE, incident_id_for

PEOPLE, CARDS, PERMISSIONS, PILOT, CHECKINS, IDENTITY, AUDIT = (
    "people", "cards", "permissions", "people_pilot", "checkins", "incident_identity", "people_audit")
MAX_PEOPLE = 50  # a pilot; every read costs Firestore quota
MAX_PERMISSION = timedelta(days=90)
MAX_ENTRIES = 50
# A check-in is used within this time of being read; the worker already drops it after 30 s without an entry.
MAX_CHECKIN_AGE = timedelta(minutes=30)
CLOCK_ALLOWANCE = timedelta(minutes=5)


def card_hash(token: str) -> str:
    return hashlib.sha256(("spectrix-card:" + token).encode()).hexdigest()


def _in_polygon(x: float, y: float, pts: list[tuple[float, float]]) -> bool:
    inside, n = False, len(pts)
    for i in range(n):
        (x1, y1), (x2, y2) = pts[i], pts[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def _segments_cross(a, b, c, d) -> bool:
    def side(p, q, r) -> float:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    return side(a, b, c) * side(a, b, d) < 0 and side(c, d, a) * side(c, d, b) < 0


def polygons_overlap(a: list[tuple[float, float]], b: list[tuple[float, float]]) -> bool:
    """True if they share an area. Shapes that only touch may count too: a gap between spot and zone is wanted."""
    edges = lambda p: [(p[i], p[(i + 1) % len(p)]) for i in range(len(p))]  # noqa: E731
    if any(_segments_cross(*e, *f) for e in edges(a) for f in edges(b)):
        return True
    centre = lambda p: (sum(q[0] for q in p) / len(p), sum(q[1] for q in p) / len(p))  # noqa: E731
    return any(_in_polygon(*q, b) for q in [*a, centre(a)]) or any(_in_polygon(*q, a) for q in [*b, centre(b)])


def permission_at(permissions: list[Permission], camera_id: str, zone_id: str, at: datetime) -> tuple[PermissionResult, Permission | None]:
    """May this person enter this zone at `at` (the time of the entry)? Valid means valid_from <= at < valid_to, not
    yet revoked, and already given at that time: a permission made afterwards cannot clear an entry."""
    here = [p for p in permissions if p.camera_id == camera_id and p.zone_id == zone_id and p.created_at <= at]
    best: tuple[PermissionResult, Permission | None] = ("none", None)
    order = ["none", "not_started", "expired", "revoked", "valid"]
    for p in here:
        if p.revoked_at is not None and p.revoked_at <= at:
            result: PermissionResult = "revoked"
        elif at < p.valid_from:
            result = "not_started"
        elif at >= p.valid_to:
            result = "expired"
        else:
            result = "valid"
        if order.index(result) > order.index(best[0]):
            best = (result, p)
    return best


class PeopleService:
    def __init__(self, store: DocumentStore, zones: ZoneRepository, incidents: IncidentRepository,
                 clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self._db, self._zones, self._incidents, self._clock = store, zones, incidents, clock

    def _audit(self, owner: str, browser: str, action: str, target: str) -> None:
        """Who changed what: the browser, not a person, because the login is shared. Never a name."""
        now = self._clock()
        self._db.create(owner, AUDIT, f"{now:%Y%m%d%H%M%S%f}-{secrets.token_hex(4)}", {"browser_id": browser, "action": action, "target": target, "at": now})

    # ------------------------------------------------------------ the pilot's camera, zone and spot
    def pilot(self, owner: str) -> Pilot | None:
        doc = self._db.get(owner, PILOT, "current")
        return Pilot.model_validate(doc) if doc else None

    def save_pilot(self, owner: str, browser: str, body: PilotSave) -> Pilot:
        zone = self._zones.get(owner, body.camera_id, body.zone_id)
        if zone is None:
            raise ApiError(404, "zone_not_found", "Save the restricted zone on this camera first.")
        if polygons_overlap([(p.x, p.y) for p in body.spot], [(p.x, p.y) for p in zone.points]):
            raise ApiError(422, "spot_in_zone", "The check-in spot must be outside the restricted zone, so people check in before they enter.")
        pilot = Pilot(**body.model_dump(), updated_at=self._clock())
        self._db.set(owner, PILOT, "current", pilot.model_dump())
        self._audit(owner, browser, "pilot_saved", f"{body.camera_id}/{body.zone_id}")
        return pilot

    def worker_point(self, owner: str | None, camera_id: str) -> WorkerCheckinPoint:
        pilot = self.pilot(owner) if owner else None
        if pilot is None or pilot.camera_id != camera_id or not pilot.enabled:
            return WorkerCheckinPoint(camera_id=camera_id, enabled=False)
        return WorkerCheckinPoint(camera_id=camera_id, enabled=True, zone_id=pilot.zone_id, spot=pilot.spot)

    # ------------------------------------------------------------ people
    def _person(self, owner: str, person_id: str) -> Person:
        doc = self._db.get(owner, PEOPLE, person_id)
        if doc is None:
            raise ApiError(404, "person_not_found", "Person not found.")
        return Person.model_validate(doc)

    def _active(self, owner: str, person_id: str) -> Person:
        person = self._person(owner, person_id)
        if person.status != "active":
            raise ApiError(409, "person_withdrawn", "This person withdrew their consent.")
        return person

    def _permissions(self, owner: str, person_id: str) -> list[Permission]:
        return [Permission.model_validate(d) for d in self._db.find(owner, PERMISSIONS, "person_id", person_id)]

    def people(self, owner: str) -> list[PersonDetail]:
        permissions = [Permission.model_validate(d) for d in self._db.find(owner, PERMISSIONS)]
        people = [PersonDetail(**d, permissions=sorted((p for p in permissions if p.person_id == d["person_id"]), key=lambda p: p.created_at, reverse=True))
                  for d in self._db.find(owner, PEOPLE)]
        return sorted(people, key=lambda p: p.created_at, reverse=True)

    def register(self, owner: str, browser: str, body: PersonCreate) -> PersonDetail:
        if sum(d["status"] == "active" for d in self._db.find(owner, PEOPLE)) >= MAX_PEOPLE:
            raise ApiError(409, "too_many_people", f"The pilot is limited to {MAX_PEOPLE} people.")
        now = self._clock()
        person = PersonDetail(person_id="per_" + secrets.token_hex(12), display_name=body.display_name, consent_notice_version=body.notice_version,
                              consent_given_at=now, created_at=now)
        self._db.create(owner, PEOPLE, person.person_id, person.model_dump(exclude={"permissions"}))
        self._audit(owner, browser, "person_registered", person.person_id)
        return person

    def withdraw(self, owner: str, browser: str, person_id: str) -> PersonDetail:
        """Consent withdrawn: the name, cards and permissions are erased. The ID stays, so past incidents say
        "withdrawn person" instead of pointing at nothing."""
        person = self._person(owner, person_id)
        for card in self._db.find(owner, CARDS, "person_id", person_id):
            self._db.delete(owner, CARDS, card["card_id"])
        for permission in self._permissions(owner, person_id):
            self._db.delete(owner, PERMISSIONS, permission.permission_id)
        if person.status == "active":
            person = person.model_copy(update={"status": "withdrawn", "display_name": None, "withdrawn_at": self._clock(), "card_issued_at": None})
            self._db.set(owner, PEOPLE, person_id, person.model_dump())
            self._audit(owner, browser, "consent_withdrawn", person_id)
        return PersonDetail(**person.model_dump())

    def issue_card(self, owner: str, browser: str, person_id: str) -> Card:
        """A new printed card. Earlier cards of this person stop working. Only the hash of the code is stored."""
        person = self._active(owner, person_id)
        token, now = "".join(secrets.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") for _ in range(26)), self._clock()
        for old in self._db.find(owner, CARDS, "person_id", person_id):
            self._db.delete(owner, CARDS, old["card_id"])
        self._db.create(owner, CARDS, card_hash(token), {"card_id": card_hash(token), "person_id": person_id, "issued_at": now})
        self._db.set(owner, PEOPLE, person_id, person.model_copy(update={"card_issued_at": now}).model_dump())
        self._audit(owner, browser, "card_issued", person_id)
        return Card(person_id=person_id, code=CARD_PREFIX + token, issued_at=now)

    def cancel_card(self, owner: str, browser: str, person_id: str) -> None:
        person = self._active(owner, person_id)
        for old in self._db.find(owner, CARDS, "person_id", person_id):
            self._db.delete(owner, CARDS, old["card_id"])
        self._db.set(owner, PEOPLE, person_id, person.model_copy(update={"card_issued_at": None}).model_dump())
        self._audit(owner, browser, "card_cancelled", person_id)

    def permit(self, owner: str, browser: str, person_id: str, body: PermissionCreate) -> Permission:
        self._active(owner, person_id)
        pilot = self.pilot(owner)
        if pilot is None or (pilot.camera_id, pilot.zone_id) != (body.camera_id, body.zone_id):
            raise ApiError(409, "not_the_pilot_zone", "Permissions can be given only for the pilot's zone.")
        now = self._clock()
        if body.valid_to <= now:
            raise ApiError(422, "permission_in_past", "The end time has already passed.")
        if body.valid_to - body.valid_from > MAX_PERMISSION:
            raise ApiError(422, "permission_too_long", f"A permission can last at most {MAX_PERMISSION.days} days.")
        permission = Permission(permission_id="prm_" + secrets.token_hex(12), person_id=person_id, created_at=now, camera_id=body.camera_id,
                                zone_id=body.zone_id, valid_from=body.valid_from.astimezone(UTC), valid_to=body.valid_to.astimezone(UTC))
        self._db.create(owner, PERMISSIONS, permission.permission_id, permission.model_dump())
        self._audit(owner, browser, "permission_given", permission.permission_id)
        return permission

    def revoke(self, owner: str, browser: str, person_id: str, permission_id: str) -> Permission:
        doc = self._db.get(owner, PERMISSIONS, permission_id)
        if doc is None or doc["person_id"] != person_id:
            raise ApiError(404, "permission_not_found", "Permission not found.")
        permission = Permission.model_validate(doc)
        if permission.revoked_at is None:
            permission = permission.model_copy(update={"revoked_at": self._clock()})
            self._db.set(owner, PERMISSIONS, permission_id, permission.model_dump())
            self._audit(owner, browser, "permission_revoked", permission_id)
        return permission

    # ------------------------------------------------------------ worker reports
    def record_checkin(self, owner: str, camera_id: str, body: CheckinReport) -> None:
        pilot = self.pilot(owner)
        if pilot is None or not pilot.enabled or pilot.camera_id != camera_id:
            raise ApiError(409, "not_the_pilot_camera", "Check-in is not set up on this camera.")
        now, read_at = self._clock(), body.read_at.astimezone(UTC)
        if not now - MAX_CHECKIN_AGE <= read_at <= now + CLOCK_ALLOWANCE:
            raise ApiError(422, "check_in_time", "read_at is too far from the server's time.")
        card = self._db.get(owner, CARDS, card_hash(body.token))
        # Stored once per checkin_id, so a retry or a second message cannot move it to another track.
        self._db.create(owner, CHECKINS, body.checkin_id, {
            "camera_id": camera_id, "session": body.session, "track_id": body.track_id, "read_at": read_at, "received_at": now,
            "person_id": card["person_id"] if card else None})

    def record_entry(self, owner: str, camera_id: str, body: EntryReport) -> str | None:
        """The identity note of one entry, decided here and once. Returns the incident ID, or None if the entry is
        outside the pilot's zone."""
        pilot = self.pilot(owner)
        if pilot is None or (pilot.camera_id, pilot.zone_id) != (camera_id, body.zone_id):
            return None
        if not body.idempotency_key.startswith(f"{camera_id}:{body.zone_id}:"):
            raise ApiError(422, "entry_mismatch", "idempotency_key does not match the camera and zone.")
        incident_id = incident_id_for(body.idempotency_key, owner)
        note = self._note(owner, camera_id, body).model_dump()

        def apply(doc: dict[str, Any] | None) -> dict[str, Any]:
            doc = doc or {"incident_id": incident_id, "camera_id": camera_id, "zone_id": body.zone_id, "entries": {}, "review": None}
            if body.event_id not in doc["entries"] and len(doc["entries"]) < MAX_ENTRIES:
                doc = {**doc, "entries": {**doc["entries"], body.event_id: note}}
            return doc

        self._db.update(owner, IDENTITY, incident_id, apply)
        return incident_id

    def _note(self, owner: str, camera_id: str, body: EntryReport) -> EntryNote:
        at = body.occurred_at.astimezone(UTC)
        unsure = lambda reason: EntryNote(event_id=body.event_id, occurred_at=at, status="not_confirmed", reason=reason)  # noqa: E731
        if body.reason != "linked":
            return unsure(body.reason)
        checkin = self._db.get(owner, CHECKINS, body.checkin_id) if body.checkin_id else None
        if checkin is None:
            return unsure("check_in_not_received")
        if (checkin["camera_id"], checkin["session"], checkin["track_id"]) != (camera_id, body.session, body.track_id) \
                or not checkin["read_at"] <= at <= checkin["read_at"] + MAX_CHECKIN_AGE:
            return unsure("check_in_mismatch")
        if checkin["person_id"] is None:
            return unsure("unknown_card")
        doc = self._db.get(owner, PEOPLE, checkin["person_id"])
        if doc is None or doc["status"] != "active":
            return unsure("person_withdrawn")
        result, permission = permission_at(self._permissions(owner, checkin["person_id"]), camera_id, body.zone_id, at)
        return EntryNote(event_id=body.event_id, occurred_at=at, status="valid_permission" if result == "valid" else "invalid_permission",
                         reason="linked", permission=result, person_id=checkin["person_id"],
                         permission_id=permission.permission_id if permission else None, checked_in_at=checkin["read_at"])

    # ------------------------------------------------------------ what the operator sees
    def identities(self, owner: str, incident_ids: list[str]) -> list[IncidentIdentity]:
        pilot = self.pilot(owner)
        ids = [i for i in dict.fromkeys(incident_ids) if INCIDENT_ID_RE.match(i)]
        docs = self._db.get_many(owner, IDENTITY, ids)
        names = {d["person_id"]: d["display_name"] for d in self._db.find(owner, PEOPLE)} if docs else {}
        out = []
        for incident_id in ids:
            incident = self._incidents.get(incident_id, owner)
            if incident is None:
                continue
            doc = docs.get(incident_id)
            in_pilot = pilot is not None and pilot.enabled and (incident.camera_id, incident.zone_id) == (pilot.camera_id, pilot.zone_id)
            if doc is None and not (in_pilot and incident.created_at >= pilot.updated_at):
                continue  # not a pilot entry: no identity claim at all
            out.append(self._summary(incident_id, doc, incident.event_count, names))
        return out

    def _summary(self, incident_id: str, doc: dict[str, Any] | None, event_count: int, names: dict[str, str | None]) -> IncidentIdentity:
        notes = sorted((EntryNote.model_validate(n) for n in (doc or {}).get("entries", {}).values()), key=lambda n: n.occurred_at)
        review = Review.model_validate(doc["review"]) if doc and doc.get("review") else None
        base = {"incident_id": incident_id, "entries": len(notes), "review": review}
        bad = next((n for n in notes if n.status == "invalid_permission"), None)
        unsure = next((n for n in notes if n.status == "not_confirmed"), None)
        # Every entry of the incident must be the same confirmed check-in. One doubtful entry makes the incident doubtful.
        if bad is None and (unsure is not None or len(notes) < event_count or len({n.person_id for n in notes}) != 1):
            return IncidentIdentity(**base, status="not_confirmed", reason=unsure.reason if unsure else "entry_not_checked")
        note = bad or notes[-1]
        name = names.get(note.person_id)
        if name is None:
            return IncidentIdentity(**base, status="not_confirmed", reason="person_withdrawn")
        if review is not None and review.verdict != "same_person":
            # The operator looked and could not say it was this person, so the card proves nothing here.
            return IncidentIdentity(**base, status="not_confirmed", reason="operator_rejected")
        return IncidentIdentity(**base, status=note.status, reason=note.reason, permission=note.permission, evidence="printed_qr",
                                person_id=note.person_id, person_name=name, checked_in_at=note.checked_in_at)

    def review(self, owner: str, browser: str, incident_id: str, verdict: Verdict) -> IncidentIdentity:
        incident = self._incidents.get(incident_id, owner) if INCIDENT_ID_RE.match(incident_id) else None
        if incident is None:
            raise ApiError(404, "incident_not_found", "Incident not found.")
        doc = self._db.get(owner, IDENTITY, incident_id)
        if doc is None or not any(n["person_id"] for n in doc["entries"].values()):
            raise ApiError(409, "nothing_to_review", "No check-in is linked to this incident.")
        review = Review(verdict=verdict, reviewed_at=self._clock(), reviewed_by=browser).model_dump()
        self._db.update(owner, IDENTITY, incident_id, lambda d: {**(d or doc), "review": review})
        self._audit(owner, browser, f"review_{verdict}", incident_id)
        found = self.identities(owner, [incident_id])
        return found[0]
