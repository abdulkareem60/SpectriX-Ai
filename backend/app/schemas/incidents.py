"""Incident records and incident-endpoint payloads."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from .events import EventType, EvidenceRef, WeaponClass

IncidentStatus = Literal["new", "acknowledged"]
ReviewOutcome = Literal["unreviewed", "confirmed", "false_alert", "uncertain"]


class Incident(BaseModel):
    id: str
    event_type: EventType
    camera_id: str
    # Restricted-zone entries only. A possible weapon is seen anywhere in the picture and is not tracked to a person.
    zone_id: str | None = None
    track_id: int | None = None
    # Possible weapons only: what the detector thinks it saw. A lead for an operator to check, never a finding.
    weapon_class: WeaponClass | None = None
    status: IncidentStatus = "new"
    review_outcome: ReviewOutcome = "unreviewed"
    reviewed_at: datetime | None = None
    reviewed_by: str | None = None
    detection_score: float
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


class IncidentList(BaseModel):
    items: list[Incident]
    next_cursor: str | None = None


class AcknowledgeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: Annotated[str, Field(max_length=500)] | None = None


class IncidentReviewRequest(BaseModel):
    """An operator's answer to "is this what the detector says it is?". `unreviewed` takes the answer back."""

    model_config = ConfigDict(extra="forbid")

    outcome: ReviewOutcome


class IncidentFilters(BaseModel):
    status: IncidentStatus | None = None
    camera_id: str | None = None
    event_type: EventType | None = None
    occurred_from: AwareDatetime | None = None
    occurred_to: AwareDatetime | None = None
