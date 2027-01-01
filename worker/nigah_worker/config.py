"""Worker configuration.

Two sources, kept apart on purpose:
  * a TOML file (camera, video source, detector, zones, rule) that is safe to commit as an example;
  * environment variables / worker/.env for secrets and deployment values (API URL, worker key, RTSP URL).
"""

import tomllib
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Same identifier rule as contracts/vision-event.v1.schema.json (camera_id, zone_id).
IdStr = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")]
Unit = Annotated[float, Field(ge=0.0, le=1.0)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CameraConfig(_Strict):
    id: IdStr
    name: str = ""
    # "file": zones come from [[zones]] in this file (default). "api": zones come from the API
    # (GET /v1/worker/cameras/{id}/zones) and changes saved there apply without a restart.
    zones_source: Literal["file", "api"] = "file"
    zone_poll_seconds: float = Field(default=10.0, ge=1.0, le=3600.0)


class SourceConfig(_Strict):
    type: Literal["file", "webcam", "rtsp", "http"] = "file"
    # file
    path: str | None = None
    realtime: bool = True
    loop: bool = False
    # webcam
    device_index: int = Field(default=0, ge=0)
    # Network camera URL is read from this environment variable, never from the TOML file.
    url_env: str = "NIGAHSENSE_RTSP_URL"
    # webcam/network source reconnect policy
    reconnect_initial_seconds: float = Field(default=1.0, gt=0)
    reconnect_max_seconds: float = Field(default=30.0, gt=0)
    max_reconnect_attempts: int = Field(default=0, ge=0, description="0 = keep trying until stopped")
    max_consecutive_read_failures: int = Field(default=25, ge=1)
    # webcam/rtsp: read the camera on its own thread and analyse the newest frame each time, so a backlog can never
    # build up when detection is slower than the camera. Set false only to reproduce the old in-order reading.
    latest_frame_only: bool = True

    @model_validator(mode="after")
    def _needs_path(self) -> "SourceConfig":
        if self.type == "file" and not self.path:
            raise ValueError("source.path is required when source.type = 'file'")
        return self

class DetectorConfig(_Strict):
    model: str = "models/yolo26s.pt"
    device: str = "cpu"  # "cpu", "0" for the first CUDA GPU, or "auto"
    confidence: Unit = 0.35
    iou: Unit = 0.5
    image_size: int = Field(default=640, ge=160, le=1920)
    tracker: str = "config/trackers/bytetrack-nigah.yaml"  # ByteTrack, fuse_score off (see that file)
    frame_stride: int = Field(default=1, ge=1, description="Process every Nth frame")
    # "modal": run detection on a Modal T4 GPU. Opt in: it sends the analysed camera frames to Modal and costs money.
    backend: Literal["local", "modal"] = "local"
    remote_max_fps: float = Field(default=15.0, gt=0, le=30)
    remote_in_flight: int = Field(default=4, ge=1, le=8)
    remote_jpeg_quality: int = Field(default=90, ge=50, le=100)
    remote_max_minutes: float = Field(default=15.0, gt=0, le=60)  # the worker stops then, so a forgotten run cannot use up credits
    remote_regions: list[str] | None = None  # Modal regions for the T4; None uses modal_gpu.REGIONS. A named one such as "ap-southeast" costs more per hour.


class WeaponDetectorConfig(_Strict):
    enabled: bool = False
    model: str = "models/weapon_onnx_candidate.onnx"
    confidence: Unit = 0.40
    nms_iou: Unit = 0.45
    image_size: int = Field(default=640, ge=160, le=1920)
    frame_interval: int = Field(default=3, ge=1)


class ZoneConfig(_Strict):
    id: IdStr
    name: str = ""
    # Normalised [x, y] points: x = 0 left edge .. 1 right edge, y = 0 top edge .. 1 bottom edge.
    points: list[tuple[Unit, Unit]] = Field(min_length=3)


class RuleConfig(_Strict):
    min_score: Unit = 0.40
    confirm_frames: int = Field(default=3, ge=1)
    exit_frames: int = Field(default=5, ge=1)
    track_gap_seconds: float = Field(default=5.0, ge=0)
    reentry_cooldown_seconds: float = Field(default=30.0, ge=0)
    anchor: Literal["bottom_center", "center"] = "bottom_center"
    max_box_area: Unit | None = 0.60  # ignore boxes larger than this share of the frame (a hand on the lens)
    side_cut_area: Unit | None = 0.30  # ... or larger than this and cut off by the left or right edge


class PreviewConfig(_Strict):
    """Near-live "Camera preview" on the dashboard: a small JPEG of the analysed frames, sent to the API."""

    enabled: bool = False  # opt in: it sends camera images to the API
    interval_seconds: float = Field(default=1.0, ge=0.2, le=60.0)
    max_width: int = Field(default=640, ge=160, le=1920)
    jpeg_quality: int = Field(default=70, ge=30, le=95)


class LiveConfig(_Strict):
    """Boxes over the dashboard's live video: send the people found in every analysed frame to the API."""

    send_detections: bool = False


class EvidenceConfig(_Strict):
    """Alert snapshot: the analysed frame that triggered each alert (zone and boxes drawn in), uploaded to the API."""

    enabled: bool = False  # opt in: it sends camera images to the API
    max_width: int = Field(default=640, ge=160, le=1920)
    jpeg_quality: int = Field(default=80, ge=30, le=95)
    save_dir: str | None = "runtime/evidence"  # local copy of every snapshot (Git-ignored); None to keep none


class OutputConfig(_Strict):
    event_log: str | None = "runtime/events.jsonl"
    outbox: str = "runtime/outbox.jsonl"
    zones_cache: str = "runtime/zones-cache.json"  # last zones received from the API (zones_source = "api")
    annotated_video: str | None = None
    show_window: bool = False


class WorkerConfig(_Strict):
    camera: CameraConfig
    source: SourceConfig
    detector: DetectorConfig = DetectorConfig()
    weapon_detector: WeaponDetectorConfig = WeaponDetectorConfig()
    zones: list[ZoneConfig] = Field(default_factory=list)
    rule: RuleConfig = RuleConfig()
    output: OutputConfig = OutputConfig()
    preview: PreviewConfig = PreviewConfig()
    live: LiveConfig = LiveConfig()
    evidence: EvidenceConfig = EvidenceConfig()

    @field_validator("zones")
    @classmethod
    def _unique_zone_ids(cls, zones: list[ZoneConfig]) -> list[ZoneConfig]:
        ids = [z.id for z in zones]
        if len(ids) != len(set(ids)):
            raise ValueError("zone ids must be unique per camera")
        return zones

    @model_validator(mode="after")
    def _zones_for_file_mode(self) -> "WorkerConfig":
        if self.camera.zones_source == "file" and not self.zones:
            raise ValueError("add at least one [[zones]] block, or set [camera] zones_source = \"api\"")
        return self


class WorkerEnv(BaseSettings):
    """Secrets and deployment values. Read from the environment or worker/.env."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    nigahsense_api_url: str = "http://127.0.0.1:8000"
    nigahsense_worker_key: SecretStr = SecretStr("")
    nigahsense_request_timeout_seconds: float = 10.0
    nigahsense_max_send_attempts: int = 8
    nigahsense_http_url: str = ""


def load_config(path: str | Path) -> WorkerConfig:
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"Config file not found: {p}")
    with p.open("rb") as fh:
        data = tomllib.load(fh)
    # Relative paths in the file (video, model, outputs) are relative to the folder the worker is run from (worker/).
    return WorkerConfig.model_validate(data)
