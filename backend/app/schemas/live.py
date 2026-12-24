"""Payloads for live detections (worker -> API -> dashboard) and the camera's live-video link."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

Unit = Annotated[float, Field(ge=0.0, le=1.0)]


class DetectedPerson(BaseModel):
    model_config = ConfigDict(extra="forbid")

    track_id: Annotated[int, Field(ge=0, strict=True)]
    # Normalised to the frame: x1, y1 (top-left) and x2, y2 (bottom-right), 0..1.
    box: tuple[Unit, Unit, Unit, Unit]
    score: Unit
    in_zone: bool = False  # the person's anchor point is inside a restricted zone in this frame


class ActiveZone(BaseModel):
    """A restricted zone the worker applied to this frame, so the dashboard shows what is really enforced."""

    model_config = ConfigDict(extra="forbid")

    id: Annotated[str, Field(min_length=1, max_length=128)]
    name: Annotated[str, Field(max_length=128)] = ""
    points: Annotated[list[tuple[Unit, Unit]], Field(min_length=3, max_length=32)]


class DetectionFrame(BaseModel):
    """What the worker found in one analysed frame. Sent for every analysed frame; the API only relays it."""

    model_config = ConfigDict(extra="forbid")

    frame_index: Annotated[int, Field(ge=0)]
    # When the worker received the frame from the camera/relay (worker clock, UTC). The dashboard matches this
    # against the time each video frame reached the browser to decide which boxes belong to which picture.
    captured_at: AwareDatetime
    analysed_at: AwareDatetime  # when detection and tracking finished (worker clock)
    width: Annotated[int, Field(ge=1, le=10000)]
    height: Annotated[int, Field(ge=1, le=10000)]
    people: Annotated[list[DetectedPerson], Field(max_length=200)]
    zones: Annotated[list[ActiveZone], Field(max_length=32)] = []


class LiveVideo(BaseModel):
    camera_id: str
    kind: Literal["webrtc-whep"]
    url: str  # the relay's WHEP endpoint for this camera; never the camera's own address or password


class WatchedCamera(BaseModel):
    camera_id: str
    state: Literal["active", "stopped"]
    last_seen_at: datetime
    problem: Literal["frozen", "dark", "covered"] | None = None  # frames arrive, but they show nothing useful
    incident_id: str | None = None  # the "monitoring stopped" alert of this silence


class MonitoringStatus(BaseModel):
    cameras: list[WatchedCamera]
