"""Incident records and incident-endpoint payloads."""

from datetime import datetime
from typing import Annotated, Literal, get_args
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from .events import EventType, EvidenceRef, IdStr

# What an incident can be. Workers may only send EventType (the vision-event contract); the others are made by the
# API itself: `sos` when a person presses SOS, `monitoring_stopped` when a camera's frames stop arriving.
# `drill` is a test of the whole chain (services/drill.py).
IncidentType = Literal["restricted_zone_entry", "sos", "monitoring_stopped", "drill"]
assert set(get_args(EventType)) < set(get_args(IncidentType))

IncidentStatus = Literal["new", "acknowledged"]
ReviewOutcome = Literal["unreviewed", "confirmed", "false_alert", "uncertain"]


TimelineKind = Literal["opened", "notified", "escalated", "unanswered", "acknowledged", "resolved", "cancelled", "monitoring_restored", "delivered"]
CheckName = Literal["camera", "picture", "detector", "alert", "phone", "person"]
CheckState = Literal["pending", "passed", "failed", "skipped"]


class TimelineEntry(BaseModel):
    """One step of the response, in the order it was stored."""

    at: datetime
    kind: TimelineKind
    by: str | None = None  # the device's name, as set in Settings (the login is shared)
    detail: str | None = None
    # For "notified": devices whose push service accepted the message. It is not proof that anyone saw it.
    devices: int | None = None
    failed: int | None = None
    ms: int | None = None  # for "delivered": from sending to the device saying that it showed the notification


class DrillCheck(BaseModel):
    """One link of the chain, as a drill found it."""

    name: CheckName
    state: CheckState = "pending"
    ms: int | None = None
    detail: str | None = None


class Location(BaseModel):
    """Where a device said it was when SOS was pressed. `accuracy_m` is the radius the device itself reported."""

    model_config = ConfigDict(extra="forbid")

    latitude: Annotated[float, Field(ge=-90, le=90)]
    longitude: Annotated[float, Field(ge=-180, le=180)]
    accuracy_m: Annotated[float, Field(ge=0, le=1_000_000)]
    taken_at: AwareDatetime


class Incident(BaseModel):
    id: str
    event_type: IncidentType
    camera_id: str  # "" for an SOS with no camera
    zone_id: str = ""  # zone and track only for restricted_zone_entry
    track_id: int = 0
    status: IncidentStatus = "new"
    review_outcome: ReviewOutcome = "unreviewed"
    detection_score: float = 0.0
    occurred_at: datetime
    last_event_at: datetime
    event_count: int = 1
    first_event_id: str
    evidence: list[EvidenceRef] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    acknowledged_at: datetime | None = None
    acknowledged_by: str | None = None
    acknowledgement_note: str | None = None
    # The browser owner whose monitoring session raised it (see app/browsers.py). None: the laptop worker or an
    # older incident, which no browser can see in the app.
    owner_id: str | None = None
    session_id: str | None = None
    # The response loop (services/response.py). `escalate_at` is stored, so a restart of the API cannot lose a deadline;
    # it is null once someone answers, and for incidents older than this feature, which never escalate.
    escalate_at: datetime | None = None
    escalation_level: int = 0
    acknowledged_by_label: str | None = None
    acknowledged_by_browser: str | None = None
    resolved_at: datetime | None = None
    resolved_by_label: str | None = None
    raised_by_label: str | None = None  # SOS only
    raised_by_browser: str | None = None
    message: str | None = None
    location: Location | None = None
    timeline: list[TimelineEntry] = Field(default_factory=list)
    checks: list[DrillCheck] = Field(default_factory=list)  # drill only


class IncidentList(BaseModel):
    items: list[Incident]
    next_cursor: str | None = None


class AcknowledgeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: Annotated[str, Field(max_length=500)] | None = None


class ResolveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    outcome: Literal["confirmed", "false_alert", "uncertain"]
    note: Annotated[str, Field(max_length=500)] | None = None


class SosRequest(BaseModel):
    """`client_id` makes a retry harmless: the same press is one incident, however often it is sent."""

    model_config = ConfigDict(extra="forbid")

    client_id: UUID
    message: Annotated[str, Field(max_length=200)] | None = None
    location: Location | None = None
    camera_id: IdStr | None = None  # attach this camera's latest picture; without it, the newest picture of any camera


class DrillRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    camera_id: IdStr


class DrillResult(BaseModel):
    """What the worker's detector and zone rule made of the test person."""

    model_config = ConfigDict(extra="forbid")

    outcome: Literal["entered", "not_seen", "not_entered", "no_zones", "error"]
    pictures: Annotated[int, Field(ge=0, le=1000)] = 0  # tried
    seen: Annotated[int, Field(ge=0, le=1000)] = 0  # with the test person found
    score: Annotated[float, Field(ge=0, le=1)] = 0.0
    zone_id: IdStr | None = None
    snapshot: bool = False  # the test picture is uploaded as evidence/<camera>/<drill id>.jpg


class SosLocation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    location: Location


class IncidentFilters(BaseModel):
    status: IncidentStatus | None = None
    camera_id: str | None = None
    event_type: IncidentType | None = None
    occurred_from: AwareDatetime | None = None
    occurred_to: AwareDatetime | None = None
