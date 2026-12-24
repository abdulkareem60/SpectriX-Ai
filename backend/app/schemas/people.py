"""Registered People pilot: one camera, one zone, printed QR cards and operator review.

Three separate questions, never mixed: is this person registered (Person), what says it is them (a check-in with
their card), and may they enter this zone at this time (Permission). The answer is a note on an entry that has
already alerted. It never delays, lowers or removes an alert.
"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator

from .events import IdempotencyKey, IdStr

NOTICE_VERSION = "2026-12-24"  # the consent text shown on the People page; change it when that text changes

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
# The random part of a printed card (130 bits). Capitals and digits only: a QR code of those has bigger squares, so a
# camera reads it from farther away. The QR code holds CARD_PREFIX + this; the API keeps only its hash.
CARD_PREFIX = "SPX1:"
CardToken = Annotated[str, StringConstraints(pattern=r"^[A-Z2-7]{26}$")]

PermissionResult = Literal["valid", "none", "not_started", "expired", "revoked"]
IdentityStatus = Literal["valid_permission", "invalid_permission", "not_confirmed"]
Verdict = Literal["same_person", "different_person", "cannot_tell"]

# Why an entry could not be linked to a check-in. The first group is decided by the worker, which sees the picture.
LinkReason = Literal["linked", "no_check_in", "check_in_expired", "track_lost", "people_too_close", "card_seen_twice"]
NoteReason = Literal[
    "linked", "no_check_in", "check_in_expired", "track_lost", "people_too_close", "card_seen_twice",
    "check_in_not_received", "check_in_mismatch", "unknown_card", "person_withdrawn", "entry_not_checked", "operator_rejected",
]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---------------------------------------------------------------- the pilot's one camera and zone
class SpotPoint(_In):
    x: Annotated[float, Field(ge=0, le=1)]
    y: Annotated[float, Field(ge=0, le=1)]


class PilotSave(_In):
    """The camera and zone of the pilot, and the check-in spot on that camera: where a person stands, alone, and
    shows their card before walking into the zone."""

    camera_id: IdStr
    zone_id: IdStr
    spot: Annotated[list[SpotPoint], Field(min_length=3, max_length=12)]
    enabled: bool = True


class Pilot(PilotSave):
    updated_at: datetime


class WorkerCheckinPoint(BaseModel):
    camera_id: str
    enabled: bool
    zone_id: str | None = None
    spot: list[SpotPoint] = []


# ---------------------------------------------------------------- people, consent, cards and permissions
class PersonCreate(_In):
    display_name: Name
    adult: Literal[True]  # adults only
    consent: Literal[True]  # they read the notice and agreed, in person
    notice_version: Literal["2026-12-24"]


class PermissionCreate(_In):
    camera_id: IdStr
    zone_id: IdStr
    valid_from: AwareDatetime
    valid_to: AwareDatetime

    @field_validator("valid_to")
    @classmethod
    def _after_start(cls, v: datetime, info) -> datetime:
        start = info.data.get("valid_from")
        if start is not None and v <= start:
            raise ValueError("valid_to must be after valid_from")
        return v


class Permission(BaseModel):
    permission_id: str
    person_id: str
    camera_id: str
    zone_id: str
    valid_from: datetime
    valid_to: datetime
    created_at: datetime
    revoked_at: datetime | None = None


class Person(BaseModel):
    person_id: str
    display_name: str | None  # None once withdrawn: the name is erased
    status: Literal["active", "withdrawn"] = "active"
    consent_notice_version: str
    consent_given_at: datetime
    created_at: datetime
    withdrawn_at: datetime | None = None
    card_issued_at: datetime | None = None  # None: no working card


class PersonDetail(Person):
    permissions: list[Permission] = []


class PeopleList(BaseModel):
    items: list[PersonDetail]


class Card(BaseModel):
    """Shown once. `code` is the text of the printed QR code."""

    person_id: str
    code: str
    issued_at: datetime


# ---------------------------------------------------------------- what the worker reports
class CheckinReport(_In):
    """A card was read at the check-in spot while exactly one person stood there. The worker does not know whose it is."""

    checkin_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
    session: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9._-]{1,64}$")]
    track_id: Annotated[int, Field(ge=0, strict=True)]
    read_at: AwareDatetime
    token: CardToken


class EntryReport(_In):
    """How one zone entry (already sent as an event) links to a check-in, seen by the camera."""

    event_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f-]{36}$")]
    idempotency_key: IdempotencyKey
    zone_id: IdStr
    session: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9._-]{1,64}$")]
    track_id: Annotated[int, Field(ge=0, strict=True)]
    occurred_at: AwareDatetime
    checkin_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")] | None = None
    reason: LinkReason


# ---------------------------------------------------------------- the note on an incident
class EntryNote(BaseModel):
    event_id: str
    occurred_at: datetime
    status: IdentityStatus
    reason: NoteReason
    permission: PermissionResult | None = None
    person_id: str | None = None
    permission_id: str | None = None
    checked_in_at: datetime | None = None


class Review(BaseModel):
    verdict: Verdict
    reviewed_at: datetime
    reviewed_by: str  # the browser that answered: the shared login cannot say which operator


class ReviewRequest(_In):
    verdict: Verdict


class IncidentIdentity(BaseModel):
    """The identity status of one incident. `evidence` says how weak the proof is: a printed QR can be copied or lent."""

    incident_id: str
    status: IdentityStatus
    reason: NoteReason
    permission: PermissionResult | None = None
    evidence: Literal["printed_qr"] | None = None
    person_id: str | None = None
    person_name: str | None = None
    checked_in_at: datetime | None = None
    entries: int = 0
    review: Review | None = None


class IdentityList(BaseModel):
    """Only incidents of this browser on the pilot's camera and zone. An unknown or foreign ID is left out."""

    items: list[IncidentIdentity]
