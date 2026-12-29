"""Registered People: who is allowed where and when, and whether the person seen entering a zone is one of them.

Four separate questions, never mixed:
  * Is this person registered, with consent?                      Person (+ enrolled face templates)
  * Is the person the camera saw in the zone one of them?          the identity decision on an entry
  * May that person be in this zone at this time?                  Permission, checked at the entry's time
  * Did the operator look and agree?                               Review
Identity is a note on an entry that has already alerted. It never delays, lowers or removes an alert, and an unknown
or doubtful face is never given a name.

The method is face matching on the frames of the same camera and the same tracked person that entered the zone
(see docs/requirements.md §9). A badge or a check-in elsewhere is not evidence of who is in the zone.
"""

from datetime import datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from .events import IdempotencyKey, IdStr

# The consent text for face matching shown on the People page. Change it when that text changes. People registered for
# the retired QR pilot agreed to "2026-12-24" (no face data) and must agree again before a face is enrolled.
NOTICE_VERSION = "2026-12-27"
LEGACY_QR_NOTICE = "2026-12-24"
# Face detector + embedding model. Worker and API must use the same pair, or the numbers cannot be compared.
FACE_MODEL = "yunet_2023mar+sface_2021dec"
EMBEDDING_SIZE = 128

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Role = Literal["staff", "contractor"]
Clock = Annotated[str, StringConstraints(pattern=r"^([01]\d|2[0-3]):[0-5]\d$|^24:00$")]
Session = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9._-]{1,64}$")]

# Identity of the person seen in the zone:
#   identified   - their face matched one registered person clearly (score and margin), so a name is shown
#   uncertain    - a face that resembles a registered person, but not clearly enough to name them
#   unknown      - a clear face that matches nobody registered
#   no_evidence  - no usable face of this person: too small, turned away, hidden, or too close to someone else
IdentityStatus = Literal["identified", "uncertain", "unknown", "no_evidence"]
IdentityReason = Literal[
    "match", "low_score", "close_to_another_person", "one_sample", "conflicting_entries",
    "no_match", "no_one_enrolled",
    "no_face", "face_too_small", "people_overlap", "track_lost", "model_mismatch", "not_reported",
    "person_deleted", "operator_rejected",
]
# Permission of an identified person at the entry's time, in the site's time zone.
PermissionResult = Literal["authorised", "wrong_zone", "outside_hours", "not_started", "expired", "revoked", "no_permission"]
Verdict = Literal["same_person", "different_person", "cannot_tell"]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---------------------------------------------------------------- site
class SiteSave(_In):
    time_zone: Annotated[str, StringConstraints(min_length=1, max_length=64)]

    @field_validator("time_zone")
    @classmethod
    def _known(cls, v: str) -> str:
        try:
            ZoneInfo(v)
        except (ZoneInfoNotFoundError, ValueError) as e:
            raise ValueError("unknown time zone; use an IANA name such as Asia/Karachi") from e
        return v


class Site(SiteSave):
    updated_at: datetime | None = None
    face_matching: bool = False  # the server has the face models; without them, people can be registered but not enrolled
    test_identities_only: bool = True  # staging: only people marked as test identities can be registered


# ---------------------------------------------------------------- people and consent
class PersonCreate(_In):
    display_name: Name
    role: Role
    adult: Literal[True]  # adults only
    consent: Literal[True]  # they read the face-matching notice and agreed, in person
    notice_version: Literal["2026-12-27"]
    test_identity: bool = False  # an authorised test person (staging); required while the server is in test-only mode


class ConsentRequest(_In):
    """Consent to face matching again (needed by people registered for the retired QR pilot)."""

    adult: Literal[True]
    consent: Literal[True]
    notice_version: Literal["2026-12-27"]


class FaceTemplate(BaseModel):
    """One enrolled face. The numbers themselves never leave the API."""

    face_id: str
    created_at: datetime
    width_px: int
    detector_score: float
    model: str


class PermissionCreate(_In):
    camera_id: IdStr
    zone_id: IdStr
    days: Annotated[list[Annotated[int, Field(ge=0, le=6)]], Field(min_length=1, max_length=7)]  # 0 = Monday
    start: Clock = "00:00"
    end: Clock = "24:00"  # an end before the start runs past midnight into the next day
    valid_from: AwareDatetime
    expires_at: AwareDatetime

    @model_validator(mode="after")
    def _check(self) -> "PermissionCreate":
        if self.expires_at <= self.valid_from:
            raise ValueError("expires_at must be after valid_from")
        if self.start == self.end or (self.start == "00:00" and self.end == "00:00"):
            raise ValueError("start and end must differ; use 00:00 to 24:00 for the whole day")
        self.days = sorted(set(self.days))
        return self


class Permission(BaseModel):
    permission_id: str
    person_id: str
    camera_id: str
    zone_id: str
    days: list[int] = [0, 1, 2, 3, 4, 5, 6]
    start: str = "00:00"
    end: str = "24:00"
    valid_from: datetime
    expires_at: datetime
    created_at: datetime
    revoked_at: datetime | None = None
    legacy: bool = False  # made for the retired QR pilot: every day, any time, between its two dates


class Person(BaseModel):
    person_id: str
    display_name: str | None  # None once deleted: the name is erased
    role: Role | None = None  # None: registered for the retired QR pilot, before roles existed
    status: Literal["active", "deleted"] = "active"
    consent_notice_version: str
    consent_given_at: datetime
    created_at: datetime
    deleted_at: datetime | None = None
    faces: list[FaceTemplate] = []
    legacy_card: bool = False  # a QR card was issued for the retired pilot; it no longer does anything
    legacy: bool = False  # registered for the retired QR pilot: the name is not shown, and the record can only be deleted
    test_identity: bool = False


class PersonDetail(Person):
    permissions: list[Permission] = []
    face_consent: bool = True  # False: agreed only to the retired QR pilot; must agree again before enrolment


class PeopleList(BaseModel):
    items: list[PersonDetail]


class AuditEntry(BaseModel):
    at: datetime
    browser_id: str
    action: str
    target: str


class AuditList(BaseModel):
    items: list[AuditEntry]


# ---------------------------------------------------------------- what the worker reports
class WorkerIdentitySetting(BaseModel):
    camera_id: str
    enabled: bool
    model: str = FACE_MODEL


class FaceSample(_In):
    embedding: Annotated[list[float], Field(min_length=EMBEDDING_SIZE, max_length=EMBEDDING_SIZE)]
    width_px: Annotated[int, Field(ge=1, le=4000)]
    score: Annotated[float, Field(ge=0, le=1)]
    seen_at: AwareDatetime


class IdentityReport(_In):
    """The face evidence of one zone entry (already sent as an event), from the same camera and tracked person.
    `outcome` is the worker's own reason when it has no usable face."""

    event_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f-]{36}$")]
    idempotency_key: IdempotencyKey
    zone_id: IdStr
    session: Session
    track_id: Annotated[int, Field(ge=0, strict=True)]
    occurred_at: AwareDatetime
    outcome: Literal["faces", "no_face", "face_too_small", "people_overlap", "track_lost"]
    model: Annotated[str, StringConstraints(max_length=64)]
    faces: Annotated[list[FaceSample], Field(max_length=5)] = []
    crop_jpeg_b64: Annotated[str, StringConstraints(max_length=60_000)] | None = None  # the best face, as evidence

    @model_validator(mode="after")
    def _faces_match_outcome(self) -> "IdentityReport":
        if (self.outcome == "faces") != bool(self.faces):
            raise ValueError("faces are sent with outcome 'faces' and only then")
        return self


# ---------------------------------------------------------------- the identity of an incident
class EntryIdentity(BaseModel):
    event_id: str
    occurred_at: datetime
    status: IdentityStatus
    reason: IdentityReason
    person_id: str | None = None  # only when identified
    candidate_id: str | None = None  # uncertain: the closest registered person, NOT a match
    score: float | None = None  # best face similarity (cosine, -1..1)
    second_score: float | None = None  # best similarity to any other registered person
    samples: int = 0
    face_px: int | None = None
    model: str | None = None
    permission: PermissionResult | None = None
    permission_id: str | None = None
    has_crop: bool = False


class Review(BaseModel):
    verdict: Verdict
    reviewed_at: datetime
    reviewed_by: str  # the browser that answered: the shared login cannot say which operator


class ReviewRequest(_In):
    verdict: Verdict


class Candidate(BaseModel):
    """Shown only when the operator opens the review: the closest registered person, explicitly not a match."""

    person_id: str
    display_name: str | None
    score: float


class IncidentIdentity(BaseModel):
    incident_id: str
    status: IdentityStatus
    reason: IdentityReason
    evidence: Literal["face_match", "legacy_qr"] = "face_match"
    person_id: str | None = None
    person_name: str | None = None
    person_role: Role | None = None
    person_test_identity: bool = False
    permission: PermissionResult | None = None
    policy_exception: bool = False  # an identified person who may not be here now: flag it to the operator
    score: float | None = None
    second_score: float | None = None
    samples: int = 0
    face_px: int | None = None
    entries: int = 0
    event_id: str | None = None  # the entry this summary is about (its face crop, if any)
    has_crop: bool = False
    review: Review | None = None
    candidate: Candidate | None = None  # detail view only


class IdentityList(BaseModel):
    """Only this browser's incidents that have an identity note. An unknown or foreign ID is left out."""

    items: list[IncidentIdentity]
