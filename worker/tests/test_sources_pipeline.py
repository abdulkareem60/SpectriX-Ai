
"""Video source handling and a full pipeline run with a scripted tracker."""

import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

import cv2
import numpy as np
import pytest

from nigah_worker.config import SourceConfig, load_config
from nigah_worker.detection import TrackedPerson
from nigah_worker.pipeline import EventLog, run_pipeline
from nigah_worker.rules import RestrictedZoneRule
from nigah_worker.sources import (
    FileSource,
    Frame,
    HttpSource,
    RtspSource,
    SourceError,
    _redact,
    open_source,
    LatestFrameReader,
)
from nigah_worker.zones import Zone

W, H = 160, 120


@pytest.fixture
def video(tmp_path) -> Path:
    path = tmp_path / "clip.avi"
    writer = cv2.VideoWriter(
        str(path), cv2.VideoWriter_fourcc(*"MJPG"), 10.0, (W, H)
    )
    for i in range(20):
        writer.write(np.full((H, W, 3), i * 10, dtype=np.uint8))
    writer.release()
    return path


def test_missing_file_is_a_clear_error(tmp_path) -> None:
    with pytest.raises(SourceError, match="not found"):
        FileSource(str(tmp_path / "nope.mp4"))


def test_unreadable_file_is_a_clear_error(tmp_path) -> None:
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"this is not a video")
    with pytest.raises(SourceError):
        list(FileSource(str(bad), realtime=False).frames())


def test_reads_to_end_with_increasing_utc_timestamps(video) -> None:
    frames = list(FileSource(str(video), realtime=False).frames())
    assert len(frames) == 20
    assert [f.index for f in frames] == list(range(20))

    times = [f.captured_at for f in frames]
    assert all(t.tzinfo is UTC for t in times)
    assert times == sorted(times)
    assert times[-1] <= datetime.now(UTC)


def test_loop_marks_restart_and_stops_on_request(video) -> None:
    stop = threading.Event()
    seen = []

    for frame in FileSource(
        str(video), realtime=False, loop=True, stop=stop
    ).frames():
        seen.append(frame)
        if len(seen) == 45:
            stop.set()

    assert len(seen) == 45
    assert [f.index for f in seen if f.restarted] == [20, 40]


def test_rtsp_requires_url_env_and_redacts_credentials(monkeypatch) -> None:
    monkeypatch.delenv("NIGAHSENSE_RTSP_URL", raising=False)

    with pytest.raises(SourceError, match="NIGAHSENSE_RTSP_URL"):
        RtspSource(SourceConfig(type="rtsp"))

    assert _redact(
        "rtsp://admin:hunter2@10.0.0.5:554/stream1"
    ) == "rtsp://***@10.0.0.5:554/stream1"


def test_http_requires_url_env(monkeypatch) -> None:
    monkeypatch.delenv("NIGAHSENSE_HTTP_URL", raising=False)

    cfg = SourceConfig(type="http", url_env="NIGAHSENSE_HTTP_URL")

    with pytest.raises(SourceError, match="NIGAHSENSE_HTTP_URL"):
        HttpSource(cfg)


def test_http_source_uses_ffmpeg(monkeypatch) -> None:
    url = "http://10.78.165.199:8080/video"
    monkeypatch.setenv("NIGAHSENSE_HTTP_URL", url)

    calls = []

    class FakeCapture:
        def __init__(self, *args):
            calls.append(args)

    monkeypatch.setattr(
        "nigah_worker.sources.cv2.VideoCapture", FakeCapture
    )

    cfg = SourceConfig(type="http", url_env="NIGAHSENSE_HTTP_URL")
    source = HttpSource(cfg)

    source._open()

    assert source.describe == f"HTTP camera ({url})"
    assert calls[0][0] == url
    assert calls[0][1] == cv2.CAP_FFMPEG


def test_open_source_dispatch_http(monkeypatch) -> None:
    monkeypatch.setenv(
        "NIGAHSENSE_HTTP_URL",
        "http://10.78.165.199:8080/video",
    )

    cfg = SourceConfig(type="http", url_env="NIGAHSENSE_HTTP_URL")

    source = open_source(cfg)
    assert isinstance(source, LatestFrameReader)
    assert isinstance(source._source, HttpSource)


def test_example_config_is_valid() -> None:
    cfg = load_config(
        Path(__file__).resolve().parents[1]
        / "config"
        / "worker.example.toml"
    )

    assert cfg.source.type == "file"
    assert cfg.zones
    assert cfg.camera.id


class ScriptedTracker:
    """Person walks from the left half into the right half and stays there."""

    def __init__(self) -> None:
        self.calls = 0
        self.resets = 0

    def update(self, frame: np.ndarray) -> list[TrackedPerson]:
        x = 30 if self.calls < 5 else 120
        self.calls += 1
        return [TrackedPerson(4, (x - 5, 40, x + 5, 100), 0.83)]

    def reset(self) -> None:
        self.resets += 1


def test_pipeline_sends_one_event_for_one_person_entering(
    video, tmp_path, api_event_model
) -> None:
    zone = Zone(
        "zone-right",
        "Right",
        ((0.5, 0.0), (1.0, 0.0), (1.0, 1.0), (0.5, 1.0)),
    )
    sent = []

    stats = run_pipeline(
        FileSource(str(video), realtime=False).frames(),
        ScriptedTracker(),
        RestrictedZoneRule([zone]),
        sent.append,
        "cam-test",
        "s20261111000000abcd",
        threading.Event(),
        event_log=EventLog(str(tmp_path / "events.jsonl")),
        annotated_path=str(tmp_path / "out.mp4"),
    )

    assert stats.frames_processed == 20
    assert len(sent) == 1

    ev = api_event_model.model_validate(sent[0])
    assert (ev.camera_id, ev.zone_id, ev.track_id) == (
        "cam-test",
        "zone-right",
        4,
    )

    assert (tmp_path / "events.jsonl").read_text().count(
        "event_emitted"
    ) == 1
    assert (tmp_path / "out.mp4").stat().st_size > 0


def test_open_source_dispatch(video) -> None:
    assert isinstance(open_source(SourceConfig(type="file", path=str(video))), FileSource)


def test_entries_after_a_camera_break_get_their_own_key():
    """Track numbers start again from 1 after a break, so a new person can get an old number. Their entry must not be
    merged into the earlier person's incident."""
    class OnePerson:
        def update(self, frame):
            return [TrackedPerson(1, (10.0, 10.0, 20.0, 30.0), 0.9)]

        def reset(self):
            pass

    t = datetime(2026, 1, 1, tzinfo=UTC)
    img = np.zeros((48, 64, 3), np.uint8)
    frames = [Frame(img, i, t + timedelta(seconds=i / 10 + (20 if i >= 10 else 0)), restarted=i == 10) for i in range(20)]
    rule = RestrictedZoneRule([Zone("z", "Z", ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)))])
    sent = []
    run_pipeline(frames, OnePerson(), rule, sent.append, "cam-1", "s1", threading.Event())
    assert len(sent) == 2
    assert sent[0]["idempotency_key"] != sent[1]["idempotency_key"]
