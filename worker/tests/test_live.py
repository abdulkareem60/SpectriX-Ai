"""Newest-frame reading, live detections and alert snapshots."""

import threading
import time
from datetime import UTC, datetime, timedelta

import httpx
import numpy as np

from nigah_worker.config import SourceConfig
from nigah_worker.detection import TrackedPerson
from nigah_worker.live import DetectionPublisher, EvidenceUploader, _Snapshot, detection_payload, evidence_uri
from nigah_worker.pipeline import run_pipeline
from nigah_worker.rules import RestrictedZoneRule
from nigah_worker.sources import Frame, LatestFrameReader, WebcamSource, open_source
from nigah_worker.zones import Zone

from .test_sources_pipeline import ScriptedTracker

W, H = 160, 120


class FakeCamera:
    """A live source that delivers `fps` frames per second until stopped, with an optional reconnect."""

    def __init__(self, fps: float = 200.0, total: int = 400, restart_at: int | None = None) -> None:
        self.fps = fps
        self.total = total
        self.restart_at = restart_at
        self.describe = "fake camera"
        self.closed = threading.Event()

    def frames(self):
        try:
            for i in range(self.total):
                time.sleep(1.0 / self.fps)
                yield Frame(np.full((H, W, 3), i % 255, np.uint8), i, datetime.now(UTC), restarted=(i == self.restart_at))
        finally:
            self.closed.set()


def test_reader_hands_over_the_newest_frame_and_skips_the_rest() -> None:
    cam = FakeCamera(fps=200, total=300)
    reader = LatestFrameReader(cam, report_every_seconds=0.1)
    taken, ages = [], []
    for f in reader.frames():
        ages.append((datetime.now(UTC) - f.captured_at).total_seconds())
        taken.append(f.index)
        time.sleep(0.03)  # "detection" much slower than the camera
    assert taken == sorted(taken) and len(taken) < 150
    assert reader.skipped > 100 and reader.received == 300
    # The frame handed over is about one camera frame old at most, however slow the consumer is (in order, it would
    # be 0.03 s older for every frame taken, about 2 s by the end). Windows sleeps in ~15 ms steps, hence the margin.
    assert sorted(ages)[len(ages) // 2] < 0.02 and max(ages[1:]) < 0.1
    assert cam.closed.is_set()


def test_reader_age_does_not_grow_like_in_order_reading() -> None:
    cam = FakeCamera(fps=100, total=150)
    taken = []
    for f in LatestFrameReader(cam).frames():
        taken.append(f)
        time.sleep(0.05)  # 20 analysed per second vs 100 delivered
    lags = [(t.index / 100.0) for t in taken]
    # In order, frame k would be analysed at k * 0.05 s and fall further behind each time; here the analysed frame
    # index keeps pace with the camera (about 5 camera frames per analysed frame).
    steps = [b.index - a.index for a, b in zip(taken, taken[1:])]
    assert sum(steps) / len(steps) > 3 and lags[-1] > 1.0


def test_reconnect_is_reported_even_if_that_frame_was_skipped() -> None:
    cam = FakeCamera(fps=500, total=200, restart_at=50)
    seen = []
    for f in LatestFrameReader(cam).frames():
        seen.append(f)
        time.sleep(0.02)
    assert sum(f.restarted for f in seen) == 1
    first_restart = next(f for f in seen if f.restarted)
    assert first_restart.index >= 50


def test_closing_the_consumer_releases_the_camera() -> None:
    cam = FakeCamera(fps=100, total=10_000)
    gen = LatestFrameReader(cam).frames()
    next(gen)
    gen.close()
    assert cam.closed.wait(2.0)


def test_stop_ends_reading() -> None:
    stop = threading.Event()
    cam = FakeCamera(fps=100, total=10_000)
    n = 0
    for _ in LatestFrameReader(cam, stop).frames():
        n += 1
        if n == 3:
            stop.set()
    assert n == 3 and cam.closed.wait(2.0)


def test_live_sources_use_newest_frame_by_default() -> None:
    assert isinstance(open_source(SourceConfig(type="webcam")), LatestFrameReader)
    assert isinstance(open_source(SourceConfig(type="webcam", latest_frame_only=False)), WebcamSource)


# ---------------------------------------------------------------- detections
def test_detection_payload_is_normalised() -> None:
    t = datetime(2026, 12, 11, 10, 0, 0, 100000, tzinfo=UTC)
    p = detection_payload(7, t, t + timedelta(seconds=0.3), 640, 480,
                          [TrackedPerson(3, (64.0, 48.0, 700.0, 480.0), 0.9), TrackedPerson(4, (0, 0, 10, 10), 0.5)], {3})
    assert p["captured_at"] == "2026-12-11T10:00:00.100Z" and p["analysed_at"] == "2026-12-11T10:00:00.400Z"
    assert p["people"][0] == {"track_id": 3, "box": [0.1, 0.1, 1.0, 1.0], "score": 0.9, "in_zone": True}
    assert p["people"][1]["in_zone"] is False


def test_detection_payload_carries_the_zones_in_force() -> None:
    t = datetime(2026, 12, 11, 10, 0, 0, tzinfo=UTC)
    p = detection_payload(1, t, t, 640, 480, [], set(), [Zone("z1", "Store room", ((0.5, 0.0), (1.0, 0.0), (1.0, 1.0)))])
    assert p["zones"] == [{"id": "z1", "name": "Store room", "points": [[0.5, 0.0], [1.0, 0.0], [1.0, 1.0]]}]


def test_detection_sends_overlap_when_the_api_is_far_away() -> None:
    all_in_flight = threading.Barrier(5)  # 4 sends and this test: passes only if the sends really overlap

    def handler(request: httpx.Request) -> httpx.Response:
        all_in_flight.wait(5)
        return httpx.Response(204)

    pub = DetectionPublisher("http://api", "key", "cam-01", transport=httpx.MockTransport(handler), max_in_flight=4)
    pub.start()
    for i in range(4):
        pub.submit({"frame_index": i})
        time.sleep(0.05)
    all_in_flight.wait(5)
    time.sleep(0.2)
    pub.close()
    assert pub.sent == 4 and pub.dropped == 0


def test_detection_publisher_sends_newest_only() -> None:
    got = []
    release = threading.Event()

    def handler(request: httpx.Request) -> httpx.Response:
        release.wait(2)
        got.append(request)
        return httpx.Response(204)

    pub = DetectionPublisher("http://api", "key", "cam-01", transport=httpx.MockTransport(handler), max_in_flight=1)
    pub.start()
    pub.submit({"frame_index": 1})
    time.sleep(0.1)  # first send is in flight (blocked)
    for i in range(2, 6):
        pub.submit({"frame_index": i})
    release.set()
    time.sleep(0.3)
    pub.close()
    import json
    assert [json.loads(r.content)["frame_index"] for r in got] == [1, 5]
    assert pub.dropped == 3 and pub.sent == 2
    assert got[0].url.path == "/v1/worker/cameras/cam-01/detections" and got[0].headers["X-Worker-Key"] == "key"


# ---------------------------------------------------------------- evidence
def snapshot(event_id: str = "0b8f7a8e-7f1c-4b3e-9a51-1c2d3e4f5a6b") -> _Snapshot:
    return _Snapshot("cam-01", event_id, np.zeros((H, W, 3), np.uint8), datetime(2026, 12, 11, tzinfo=UTC))


def test_evidence_upload_and_local_copy(tmp_path) -> None:
    got = []

    def handler(request: httpx.Request) -> httpx.Response:
        got.append(request)
        return httpx.Response(201)

    up = EvidenceUploader("http://api", "key", save_dir=str(tmp_path), transport=httpx.MockTransport(handler))
    assert up.upload(snapshot())
    r = got[0]
    assert r.method == "PUT" and r.url.path == "/v1/worker/evidence/cam-01/0b8f7a8e-7f1c-4b3e-9a51-1c2d3e4f5a6b.jpg"
    assert r.headers["Content-Type"] == "image/jpeg" and r.content[:3] == b"\xff\xd8\xff"
    assert r.headers["X-Captured-At"] == "2026-12-11T00:00:00.000Z"
    assert (tmp_path / "0b8f7a8e-7f1c-4b3e-9a51-1c2d3e4f5a6b.jpg").read_bytes() == r.content


def test_evidence_retries_server_errors_but_not_rejections(tmp_path) -> None:
    codes = iter([503, 503, 201])
    up = EvidenceUploader("http://api", "key", save_dir=None, sleep=lambda _: None,
                          transport=httpx.MockTransport(lambda r: httpx.Response(next(codes))))
    assert up.upload(snapshot()) and up.sent == 1

    calls = []
    up2 = EvidenceUploader("http://api", "key", save_dir=None, sleep=lambda _: None,
                           transport=httpx.MockTransport(lambda r: calls.append(r) or httpx.Response(422)))
    assert not up2.upload(snapshot()) and len(calls) == 1 and up2.failed == 1


class RecordingEvidence:
    def __init__(self) -> None:
        self.items = []

    def submit(self, camera_id, event_id, image, captured_at) -> None:
        self.items.append((camera_id, event_id, image, captured_at))


class RecordingDetections:
    def __init__(self) -> None:
        self.items = []

    def submit(self, payload) -> None:
        self.items.append(payload)


def test_pipeline_attaches_snapshot_and_sends_boxes(api_event_model) -> None:
    zone = Zone("zone-right", "Right", ((0.5, 0.0), (1.0, 0.0), (1.0, 1.0), (0.5, 1.0)))
    frames = [Frame(np.zeros((H, W, 3), np.uint8), i, datetime.now(UTC)) for i in range(12)]
    order: list[str] = []
    evidence, detections = RecordingEvidence(), RecordingDetections()
    real_submit = evidence.submit
    evidence.submit = lambda *a: (order.append("snapshot"), real_submit(*a))
    sent = []
    run_pipeline(iter(frames), ScriptedTracker(), RestrictedZoneRule([zone]), lambda e: (order.append("event"), sent.append(e)),
                 "cam-test", "s20261211000000abcd", threading.Event(), detections=detections, evidence=evidence)
    assert len(sent) == 1 and order == ["event", "snapshot"]  # the alert goes out before the snapshot
    ev = api_event_model.model_validate(sent[0])
    assert ev.evidence is not None and ev.evidence.uri == evidence_uri("cam-test", sent[0]["event_id"])
    cam, event_id, image, captured_at = evidence.items[0]
    assert (cam, event_id) == ("cam-test", sent[0]["event_id"]) and image.shape == (H, W, 3)
    # Alert frame: the third analysed frame inside the zone (confirm_frames = 3), and its boxes were sent too.
    assert len(detections.items) == 12
    alert_frame = detections.items[7]
    assert alert_frame["people"][0]["in_zone"] is True and detections.items[0]["people"][0]["in_zone"] is False
