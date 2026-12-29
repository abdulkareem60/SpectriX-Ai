"""Registered People: registration with consent, face enrolment, permissions by zone, day and time, and the identity
note on a zone entry.

Everything belongs to one browser owner, like zones: a person registered in one browser is unknown in every other.
Nothing here can stop, change or remove an incident. If any part fails, the incident stays as it is.

Identity comes only from faces of the tracked person who entered the zone, seen by that zone's camera (the worker
sends them; see worker/nigah_worker/faces.py). Enrolled templates never leave the API: the worker sends samples, the
API compares. A name is attached only when the evidence is clear; see `decide`.

The retired QR pilot left records in some owners' data: people (no role), permissions (two dates), cards, a check-in
point, check-ins and identity notes. They are not deleted. People and permissions are read as they are (a legacy
person must agree to the face-matching notice before a face is enrolled; a legacy permission means every day, any
time, between its dates). Cards, check-ins and the check-in point are no longer read. An incident with an old QR note
shows it as "retired QR check-in", never as identity evidence. Removing those records is a separate, owner-approved
step (docs/status.md).
"""

import base64
import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from ..errors import ApiError
from ..repositories.base import DocumentStore, IncidentRepository, ZoneRepository
from ..schemas.people import (
    FACE_MODEL,
    NOTICE_VERSION,
    AuditEntry,
    Candidate,
    EntryIdentity,
    FaceSample,
    FaceTemplate,
    IdentityReason,
    IdentityReport,
    IdentityStatus,
    IncidentIdentity,
    Permission,
    PermissionCreate,
    PermissionResult,
    Person,
    PersonCreate,
    PersonDetail,
    Review,
    Site,
    SiteSave,
    Verdict,
)
from .faces import MIN_ENROL_SCORE, MIN_ENROL_WIDTH, FaceEngine, cosine
from .incidents import INCIDENT_ID_RE, incident_id_for

PEOPLE, FACES, PERMISSIONS, SITE, IDENTITY, CROPS, AUDIT = (
    "people", "people_faces", "permissions", "people_site", "identity_evidence", "identity_crops", "people_audit")
LEGACY_CARDS, LEGACY_IDENTITY = "cards", "incident_identity"  # retired QR pilot; read-only except on person deletion
MAX_PEOPLE = 50  # a pilot; every read costs Firestore quota
MAX_FACES = 5
MAX_ENROL_BYTES = 5_000_000
MAX_PERMISSION = timedelta(days=366)
MAX_ENTRIES = 50
DEFAULT_TIME_ZONE = "Asia/Karachi"

# Matching thresholds (cosine similarity of SFace embeddings). 0.363 is the same-person threshold in OpenCV's own SFace
# demo and tutorial. A name needs more: MATCH, a margin over every other registered person, and two samples that agree
# (or one very clear one). Measured on the evaluation in docs/requirements.md §9 before being set.
REFERENCE = 0.363
MATCH = 0.50
MARGIN = 0.08
ONE_SAMPLE_MATCH = 0.60
MIN_FACE_PX = 40  # IEC 62676-4: about 40 px across a face for identification-grade detail


def _minutes(clock: str) -> int:
    h, m = clock.split(":")
    return int(h) * 60 + int(m)


def in_window(local: datetime, days: list[int], start: str, end: str) -> bool:
    """`local` is a wall-clock time at the site. A window that ends before it starts belongs to the day it starts on."""
    m, s, e, day = local.hour * 60 + local.minute, _minutes(start), _minutes(end), local.weekday()
    if s < e:
        return day in days and s <= m < e
    return (day in days and m >= s) or ((day - 1) % 7 in days and m < e)


def permission_at(permissions: list[Permission], camera_id: str, zone_id: str, at: datetime, tz: ZoneInfo) -> tuple[PermissionResult, Permission | None]:
    """May this person be in this zone at `at` (the entry's time)? A permission made afterwards cannot clear an entry,
    and one revoked before it does not count. The most useful answer wins, in this order: authorised, outside_hours,
    expired, revoked, not_started (all for this zone), wrong_zone (allowed now, but elsewhere), no_permission."""
    order: list[PermissionResult] = ["no_permission", "wrong_zone", "not_started", "revoked", "expired", "outside_hours", "authorised"]
    best: tuple[PermissionResult, Permission | None] = ("no_permission", None)
    local = at.astimezone(tz)
    for p in permissions:
        if p.created_at > at:
            continue
        here = (p.camera_id, p.zone_id) == (camera_id, zone_id)
        if p.revoked_at is not None and p.revoked_at <= at:
            result: PermissionResult = "revoked"
        elif at < p.valid_from:
            result = "not_started"
        elif at >= p.expires_at:
            result = "expired"
        elif not in_window(local, p.days, p.start, p.end):
            result = "outside_hours"
        else:
            result = "authorised"
        if not here:
            if result != "authorised":
                continue
            result = "wrong_zone"
        if order.index(result) > order.index(best[0]):
            best = (result, p)
    return best


def decide(samples: list[FaceSample], gallery: dict[str, list[list[float]]]) -> tuple[IdentityStatus, IdentityReason, str | None, str | None, float | None, float | None]:
    """(status, reason, person_id, candidate_id, best score, second score) for the faces of one tracked person.
    `gallery` maps each registered person to their enrolled templates."""
    usable = [s for s in samples if s.width_px >= MIN_FACE_PX]
    if not usable:
        return "no_evidence", "face_too_small" if samples else "no_face", None, None, None, None
    if not gallery:
        return "unknown", "no_one_enrolled", None, None, None, None
    # per sample, per person: the best similarity to any of that person's templates
    per = [{pid: max(cosine(s.embedding, t) for t in temps) for pid, temps in gallery.items() if temps} for s in usable]
    def person_score(pid: str) -> float:  # two samples must agree: the second best of them counts
        vals = sorted((p[pid] for p in per), reverse=True)
        return vals[1] if len(vals) > 1 else vals[0]
    scores = sorted(((person_score(pid), pid) for pid in gallery if gallery[pid]), reverse=True)
    best, pid = scores[0]
    second = scores[1][0] if len(scores) > 1 else None
    b, s2 = round(best, 4), None if second is None else round(second, 4)
    clear = second is None or best - second >= MARGIN
    if best >= MATCH and clear:
        if len(usable) >= 2 or best >= ONE_SAMPLE_MATCH:
            return "identified", "match", pid, None, b, s2
        return "uncertain", "one_sample", None, pid, b, s2
    if best >= MATCH:
        return "uncertain", "close_to_another_person", None, pid, b, s2
    if best >= REFERENCE:
        return "uncertain", "low_score", None, pid, b, s2
    return "unknown", "no_match", None, None, b, s2


class PeopleService:
    def __init__(self, store: DocumentStore, zones: ZoneRepository, incidents: IncidentRepository, faces: FaceEngine | None = None,
                 clock: Callable[[], datetime] = lambda: datetime.now(UTC), test_identities_only: bool = True) -> None:
        self._db, self._zones, self._incidents, self._faces, self._clock = store, zones, incidents, faces, clock
        self._test_only = test_identities_only

    def _audit(self, owner: str, browser: str, action: str, target: str) -> None:
        """Who changed what: the browser, not a person, because the login is shared. Never a name."""
        now = self._clock()
        self._db.create(owner, AUDIT, f"{now:%Y%m%d%H%M%S%f}-{secrets.token_hex(4)}", {"browser_id": browser, "action": action, "target": target, "at": now})

    def audit(self, owner: str, limit: int = 200) -> list[AuditEntry]:
        rows = sorted(self._db.find(owner, AUDIT), key=lambda d: d["at"], reverse=True)[:limit]
        return [AuditEntry.model_validate(d) for d in rows]

    # ------------------------------------------------------------ site
    def site(self, owner: str) -> Site:
        doc = self._db.get(owner, SITE, "current")
        site = Site.model_validate(doc) if doc else Site(time_zone=DEFAULT_TIME_ZONE)
        return site.model_copy(update={"face_matching": self._faces is not None, "test_identities_only": self._test_only})

    def save_site(self, owner: str, browser: str, body: SiteSave) -> Site:
        self._db.set(owner, SITE, "current", {"time_zone": body.time_zone, "updated_at": self._clock()})
        self._audit(owner, browser, "site_time_zone_set", body.time_zone)
        return self.site(owner)

    # ------------------------------------------------------------ people
    @staticmethod
    def _read_person(doc: dict[str, Any], faces: list[dict[str, Any]]) -> PersonDetail:
        legacy_status = doc.get("status") == "withdrawn"
        legacy = doc.get("role") is None  # the retired QR pilot had no roles; its names are never shown again
        return PersonDetail(
            person_id=doc["person_id"], display_name=None if legacy else doc.get("display_name"), role=doc.get("role"),
            legacy=legacy, test_identity=bool(doc.get("test_identity")),
            status="deleted" if legacy_status or doc.get("status") == "deleted" else "active",
            consent_notice_version=doc["consent_notice_version"], consent_given_at=doc["consent_given_at"], created_at=doc["created_at"],
            deleted_at=doc.get("deleted_at") or doc.get("withdrawn_at"), legacy_card=doc.get("card_issued_at") is not None or doc.get("legacy_card", False),
            faces=sorted((FaceTemplate.model_validate(f) for f in faces), key=lambda f: f.created_at),
            face_consent=doc["consent_notice_version"] == NOTICE_VERSION)

    @staticmethod
    def _read_permission(doc: dict[str, Any]) -> Permission:
        if "expires_at" in doc:
            return Permission.model_validate(doc)
        return Permission(permission_id=doc["permission_id"], person_id=doc["person_id"], camera_id=doc["camera_id"], zone_id=doc["zone_id"],
                          valid_from=doc["valid_from"], expires_at=doc["valid_to"], created_at=doc["created_at"],
                          revoked_at=doc.get("revoked_at"), legacy=True)

    def _person(self, owner: str, person_id: str) -> PersonDetail:
        doc = self._db.get(owner, PEOPLE, person_id)
        if doc is None:
            raise ApiError(404, "person_not_found", "Person not found.")
        return self._read_person(doc, self._db.find(owner, FACES, "person_id", person_id))

    def _active(self, owner: str, person_id: str) -> PersonDetail:
        person = self._person(owner, person_id)
        if person.status != "active":
            raise ApiError(409, "person_deleted", "This person's record was deleted.")
        return person

    def _permissions(self, owner: str, person_id: str) -> list[Permission]:
        return [self._read_permission(d) for d in self._db.find(owner, PERMISSIONS, "person_id", person_id)]

    def people(self, owner: str) -> list[PersonDetail]:
        permissions = [self._read_permission(d) for d in self._db.find(owner, PERMISSIONS)]
        faces = self._db.find(owner, FACES)
        out = []
        for d in self._db.find(owner, PEOPLE):
            p = self._read_person(d, [f for f in faces if f["person_id"] == d["person_id"]])
            p.permissions = sorted((x for x in permissions if x.person_id == p.person_id), key=lambda x: x.created_at, reverse=True)
            out.append(p)
        return sorted(out, key=lambda p: p.created_at, reverse=True)

    def register(self, owner: str, browser: str, body: PersonCreate) -> PersonDetail:
        if sum(d.get("status") == "active" for d in self._db.find(owner, PEOPLE)) >= MAX_PEOPLE:
            raise ApiError(409, "too_many_people", f"The pilot is limited to {MAX_PEOPLE} people.")
        if self._test_only and not body.test_identity:
            raise ApiError(422, "test_identities_only", "This server accepts only authorised test identities. Do not enrol real people here.")
        now = self._clock()
        doc = {"person_id": "per_" + secrets.token_hex(12), "display_name": body.display_name, "role": body.role, "status": "active",
               "consent_notice_version": body.notice_version, "consent_given_at": now, "created_at": now, "test_identity": body.test_identity}
        self._db.create(owner, PEOPLE, doc["person_id"], doc)
        self._audit(owner, browser, "person_registered", doc["person_id"])
        return self._read_person(doc, [])

    def delete(self, owner: str, browser: str, person_id: str) -> PersonDetail:
        """Erases the name, role, face templates, permissions and any old QR card. The ID stays, so past incidents say
        "deleted person" instead of pointing at nothing. Incident records and their snapshots are kept: they are the
        incident's evidence, under the incident retention rule."""
        doc = self._db.get(owner, PEOPLE, person_id)
        if doc is None:
            raise ApiError(404, "person_not_found", "Person not found.")
        for f in self._db.find(owner, FACES, "person_id", person_id):
            self._db.delete(owner, FACES, f["face_id"])
        for p in self._db.find(owner, PERMISSIONS, "person_id", person_id):
            self._db.delete(owner, PERMISSIONS, p["permission_id"])
        for card in self._db.find(owner, LEGACY_CARDS, "person_id", person_id):
            self._db.delete(owner, LEGACY_CARDS, card["card_id"])
        if doc.get("status") == "active":
            doc = {**doc, "status": "deleted", "display_name": None, "role": None, "deleted_at": self._clock(), "card_issued_at": None}
            self._db.set(owner, PEOPLE, person_id, doc)
            self._audit(owner, browser, "person_deleted", person_id)
        return self._read_person(doc, [])

    # ------------------------------------------------------------ faces
    def enrol(self, owner: str, browser: str, person_id: str, image: bytes) -> FaceTemplate:
        person = self._active(owner, person_id)
        if person.legacy or not person.face_consent:
            raise ApiError(409, "legacy_record", "This record is from the retired QR pilot. Register the person again if they agree to face matching.")
        if self._faces is None:
            raise ApiError(503, "face_matching_unavailable", "Face matching is not set up on this server.")
        if len(person.faces) >= MAX_FACES:
            raise ApiError(409, "too_many_faces", f"A person can have at most {MAX_FACES} enrolled photos.")
        if not image or len(image) > MAX_ENROL_BYTES:
            raise ApiError(413, "photo_too_large", "Send one JPEG or PNG photo up to 5 MB.")
        try:
            found = self._faces.faces(image)
        except ValueError as e:
            raise ApiError(415, "not_a_photo", "Send one JPEG or PNG photo.") from e
        if not found:
            raise ApiError(422, "no_face", "No face was found in the photo.")
        if len(found) > 1:
            raise ApiError(422, "several_faces", "The photo shows more than one face. Use a photo of this person alone.")
        face = found[0]
        if face.width_px < MIN_ENROL_WIDTH or face.score < MIN_ENROL_SCORE:
            raise ApiError(422, "face_unclear", f"The face is too small or unclear (needs at least {MIN_ENROL_WIDTH} px across, facing the camera).")
        for other, templates in self._gallery(owner).items():
            if other != person_id and any(cosine(face.embedding, t) >= MATCH for t in templates):
                raise ApiError(409, "looks_like_someone_else", "This face matches another registered person. Check that the photo is of the right person.")
        now = self._clock()
        doc = {"face_id": "fac_" + secrets.token_hex(12), "person_id": person_id, "created_at": now, "width_px": face.width_px,
               "detector_score": face.score, "model": self._faces.model, "embedding": face.embedding,
               "crop_jpeg_b64": base64.b64encode(face.crop_jpeg).decode()}
        self._db.create(owner, FACES, doc["face_id"], doc)
        self._audit(owner, browser, "face_enrolled", f"{person_id}/{doc['face_id']}")
        return FaceTemplate.model_validate(doc)

    def remove_face(self, owner: str, browser: str, person_id: str, face_id: str) -> None:
        doc = self._db.get(owner, FACES, face_id)
        if doc is None or doc["person_id"] != person_id:
            raise ApiError(404, "face_not_found", "Enrolled photo not found.")
        self._db.delete(owner, FACES, face_id)
        self._audit(owner, browser, "face_removed", f"{person_id}/{face_id}")

    def face_image(self, owner: str, person_id: str, face_id: str) -> bytes:
        doc = self._db.get(owner, FACES, face_id)
        if doc is None or doc["person_id"] != person_id or not doc.get("crop_jpeg_b64"):
            raise ApiError(404, "face_not_found", "Enrolled photo not found.")
        return base64.b64decode(doc["crop_jpeg_b64"])

    def _gallery(self, owner: str) -> dict[str, list[list[float]]]:
        active = {d["person_id"] for d in self._db.find(owner, PEOPLE) if d.get("status") == "active" and d.get("consent_notice_version") == NOTICE_VERSION}
        out: dict[str, list[list[float]]] = {}
        for f in self._db.find(owner, FACES):
            if f["person_id"] in active and f.get("model") == FACE_MODEL:
                out.setdefault(f["person_id"], []).append(f["embedding"])
        return out

    def matching_enabled(self, owner: str) -> bool:
        return bool(self._gallery(owner))

    # ------------------------------------------------------------ permissions
    def permit(self, owner: str, browser: str, person_id: str, body: PermissionCreate) -> Permission:
        self._active(owner, person_id)
        if self._zones.get(owner, body.camera_id, body.zone_id) is None:
            raise ApiError(404, "zone_not_found", "Save this zone on this camera first.")
        now = self._clock()
        if body.expires_at <= now:
            raise ApiError(422, "permission_in_past", "The expiry has already passed.")
        if body.expires_at - body.valid_from > MAX_PERMISSION:
            raise ApiError(422, "permission_too_long", f"A permission can last at most {MAX_PERMISSION.days} days.")
        permission = Permission(permission_id="prm_" + secrets.token_hex(12), person_id=person_id, created_at=now, camera_id=body.camera_id,
                                zone_id=body.zone_id, days=body.days, start=body.start, end=body.end,
                                valid_from=body.valid_from.astimezone(UTC), expires_at=body.expires_at.astimezone(UTC))
        self._db.create(owner, PERMISSIONS, permission.permission_id, permission.model_dump())
        self._audit(owner, browser, "permission_given", permission.permission_id)
        return permission

    def revoke(self, owner: str, browser: str, person_id: str, permission_id: str) -> Permission:
        doc = self._db.get(owner, PERMISSIONS, permission_id)
        if doc is None or doc["person_id"] != person_id:
            raise ApiError(404, "permission_not_found", "Permission not found.")
        permission = self._read_permission(doc)
        if permission.revoked_at is None:
            now = self._clock()
            self._db.set(owner, PERMISSIONS, permission_id, {**doc, "revoked_at": now})
            permission = permission.model_copy(update={"revoked_at": now})
            self._audit(owner, browser, "permission_revoked", permission_id)
        return permission

    # ------------------------------------------------------------ worker reports
    def record_identity(self, owner: str, camera_id: str, body: IdentityReport) -> str:
        """The identity note of one entry, decided here and once (a retry changes nothing). Returns the incident ID."""
        if not body.idempotency_key.startswith(f"{camera_id}:{body.zone_id}:"):
            raise ApiError(422, "entry_mismatch", "idempotency_key does not match the camera and zone.")
        incident_id = incident_id_for(body.idempotency_key, owner)
        at = body.occurred_at.astimezone(UTC)
        entry = EntryIdentity(event_id=body.event_id, occurred_at=at, status="no_evidence", reason="no_face", samples=len(body.faces), model=body.model,
                              face_px=max((f.width_px for f in body.faces), default=None))
        if body.model != FACE_MODEL:
            entry.reason = "model_mismatch"
        elif body.outcome != "faces":
            entry.reason = body.outcome
        else:
            status, reason, pid, candidate, best, second = decide(body.faces, self._gallery(owner))
            entry = entry.model_copy(update={"status": status, "reason": reason, "person_id": pid, "candidate_id": candidate, "score": best, "second_score": second})
            if pid is not None:
                result, permission = permission_at(self._permissions(owner, pid), camera_id, body.zone_id, at, ZoneInfo(self.site(owner).time_zone))
                entry = entry.model_copy(update={"permission": result, "permission_id": permission.permission_id if permission else None})
        if body.crop_jpeg_b64:
            try:
                base64.b64decode(body.crop_jpeg_b64, validate=True)
                entry.has_crop = self._db.create(owner, CROPS, body.event_id, {"incident_id": incident_id, "jpeg_b64": body.crop_jpeg_b64}) or \
                    self._db.get(owner, CROPS, body.event_id) is not None
            except ValueError:
                entry.has_crop = False
        note = entry.model_dump()

        def apply(doc: dict[str, Any] | None) -> dict[str, Any]:
            doc = doc or {"incident_id": incident_id, "camera_id": camera_id, "zone_id": body.zone_id, "entries": {}, "review": None}
            if body.event_id not in doc["entries"] and len(doc["entries"]) < MAX_ENTRIES:
                doc = {**doc, "entries": {**doc["entries"], body.event_id: note}}
            return doc

        self._db.update(owner, IDENTITY, incident_id, apply)
        return incident_id

    # ------------------------------------------------------------ what the operator sees
    def identities(self, owner: str, incident_ids: list[str], detail: bool = False) -> list[IncidentIdentity]:
        ids = [i for i in dict.fromkeys(incident_ids) if INCIDENT_ID_RE.match(i)]
        docs = self._db.get_many(owner, IDENTITY, ids)
        legacy = self._db.get_many(owner, LEGACY_IDENTITY, [i for i in ids if i not in docs])
        people = {d["person_id"]: d for d in self._db.find(owner, PEOPLE)} if docs else {}
        out = []
        for incident_id in ids:
            if incident_id not in docs and incident_id not in legacy:
                continue
            incident = self._incidents.get(incident_id, owner)
            if incident is None:
                continue
            if incident_id in docs:
                out.append(self._summary(incident_id, docs[incident_id], people, detail))
            else:  # the retired QR pilot's note: kept and shown as such, never as evidence of who it was
                out.append(IncidentIdentity(incident_id=incident_id, status="no_evidence", reason="not_reported", evidence="legacy_qr",
                                            entries=len(legacy[incident_id].get("entries", {}))))
        return out

    def _summary(self, incident_id: str, doc: dict[str, Any], people: dict[str, dict[str, Any]], detail: bool) -> IncidentIdentity:
        notes = sorted((EntryIdentity.model_validate(n) for n in doc.get("entries", {}).values()), key=lambda n: n.occurred_at)
        review = Review.model_validate(doc["review"]) if doc.get("review") else None
        base: dict[str, Any] = {"incident_id": incident_id, "entries": len(notes), "review": review}
        if not notes:
            return IncidentIdentity(**base, status="no_evidence", reason="not_reported")
        named = [n for n in notes if n.status == "identified"]
        rank = {"identified": 3, "uncertain": 2, "unknown": 1, "no_evidence": 0}
        if len({n.person_id for n in named}) > 1:  # one tracked person, two names: the evidence contradicts itself
            note = max(named, key=lambda n: n.score or 0)
            return self._from_note(base, note, status="uncertain", reason="conflicting_entries", people=people, detail=detail)
        if named:
            note = next((n for n in named if n.permission != "authorised"), named[-1])  # an exception outranks a clean entry
        else:
            top = max(rank[n.status] for n in notes)
            note = [n for n in notes if rank[n.status] == top][-1]
        return self._from_note(base, note, people=people, detail=detail)

    def _from_note(self, base: dict[str, Any], note: EntryIdentity, people: dict[str, dict[str, Any]], detail: bool,
                   status: IdentityStatus | None = None, reason: IdentityReason | None = None) -> IncidentIdentity:
        out = IncidentIdentity(**base, status=status or note.status, reason=reason or note.reason, score=note.score, second_score=note.second_score,
                               samples=note.samples, face_px=note.face_px, event_id=note.event_id, has_crop=note.has_crop)
        review = base["review"]
        if out.status == "identified":
            person = people.get(note.person_id or "", {})
            if review is not None and review.verdict != "same_person":
                # The operator looked and could not say it was this person: no name, and nothing to flag.
                return out.model_copy(update={"status": "uncertain", "reason": "operator_rejected"})
            out = out.model_copy(update={"person_id": note.person_id, "permission": note.permission,
                                         "policy_exception": note.permission is not None and note.permission != "authorised"})
            if person.get("status") != "active":
                return out.model_copy(update={"reason": "person_deleted"})
            return out.model_copy(update={"person_name": person.get("display_name"), "person_role": person.get("role"),
                                          "person_test_identity": bool(person.get("test_identity"))})
        if out.status == "uncertain" and review is not None and review.verdict != "same_person":
            return out.model_copy(update={"reason": "operator_rejected"})  # the closest person is not shown again either
        if detail and out.status == "uncertain":
            cand_id = note.candidate_id or note.person_id
            cand = people.get(cand_id or "")
            if cand and cand.get("status") == "active" and note.score is not None:
                out.candidate = Candidate(person_id=cand_id, display_name=cand.get("display_name"), score=note.score)
        return out

    def reference_image(self, owner: str, incident_id: str) -> bytes:
        """The enrolled photo of the person this incident was matched or nearly matched to, for the operator to compare
        with the face the camera saw. Nothing for unknown, no-evidence or deleted people."""
        found = self.identities(owner, [incident_id], detail=True) if INCIDENT_ID_RE.match(incident_id) else []
        note = found[0] if found else None
        pid = note and (note.person_id if note.status == "identified" else note.candidate.person_id if note.candidate else None)
        person = self._db.get(owner, PEOPLE, pid) if pid else None
        faces = sorted((f for f in self._db.find(owner, FACES) if f["person_id"] == pid and f.get("crop_jpeg_b64")), key=lambda f: f["created_at"]) if person and person.get("status") == "active" else []
        if not faces:
            raise ApiError(404, "face_not_found", "No enrolled photo to compare with.")
        return base64.b64decode(faces[0]["crop_jpeg_b64"])

    def probe_image(self, owner: str, incident_id: str, event_id: str) -> bytes:
        doc = self._db.get(owner, CROPS, event_id) if INCIDENT_ID_RE.match(incident_id) else None
        if doc is None or doc.get("incident_id") != incident_id:
            raise ApiError(404, "face_not_found", "No face image for this entry.")
        return base64.b64decode(doc["jpeg_b64"])

    def review(self, owner: str, browser: str, incident_id: str, verdict: Verdict) -> IncidentIdentity:
        incident = self._incidents.get(incident_id, owner) if INCIDENT_ID_RE.match(incident_id) else None
        if incident is None:
            raise ApiError(404, "incident_not_found", "Incident not found.")
        doc = self._db.get(owner, IDENTITY, incident_id)
        if doc is None or not any(n.get("person_id") or n.get("candidate_id") for n in doc["entries"].values()):
            raise ApiError(409, "nothing_to_review", "No registered person was matched or nearly matched on this incident.")
        review = Review(verdict=verdict, reviewed_at=self._clock(), reviewed_by=browser).model_dump()
        self._db.update(owner, IDENTITY, incident_id, lambda d: {**(d or doc), "review": review})
        self._audit(owner, browser, f"review_{verdict}", incident_id)
        return self.identities(owner, [incident_id], detail=True)[0]
