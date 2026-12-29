"""Remote (GPU) detection: order, throughput despite delay, failures, reconnects and the paid-session limit."""

import threading
import time
from datetime import UTC, datetime

import numpy as np
import pytest

from nigah_worker.config import DetectorConfig
from nigah_worker.detection import TrackedPerson
from nigah_worker.remote_detection import RemoteDetectionTracker, SessionLimitReached
from nigah_worker.sources import Frame


class RecordingTracker:
    def __init__(self, _yaml: str = "") -> None:
        self.resets = 0

    def __call__(self, boxes, _frame):
        return [TrackedPerson(i, tuple(float(v) for v in b[:4]), float(b[4])) for i, b in enumerate(boxes)]

    def reset(self) -> None:
        self.resets += 1


def frames(n: int, restart_at: int | None = None):
    for i in range(n):
        yield Frame(np.full((48, 64, 3), i, np.uint8), i, datetime.now(UTC), restarted=(i == restart_at))


def brightness(jpeg: bytes) -> int:
    import cv2

    return round(float(cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR).mean()))


def tracker(detect, **kw) -> RemoteDetectionTracker:
    kw = {"max_fps": 1000.0, "jpeg_quality": 100} | kw
    return RemoteDetectionTracker(detect, "", make_tracker=RecordingTracker, **kw)


def test_results_stay_with_their_frame_and_in_order_even_if_they_arrive_out_of_order() -> None:
    def detect(jpeg, conf, iou, imgsz):
        v = brightness(jpeg)
        time.sleep(0.05 if v % 2 == 0 else 0.005)
        return {"boxes": [[v, 0, v + 1, 10, 0.9, 0], [0, 0, 1, 1, 0.1, 0]]}

    t = tracker(detect)
    got = []
    for f in t.stream(frames(20)):
        people = t.update(f.image)
        assert [p.box[0] for p in people] == [float(f.index)]  # right frame; the 0.1-score box is below conf
        got.append(f.index)
    assert got == list(range(20)) and t.failed == 0


def test_frame_rate_does_not_depend_on_the_delay() -> None:
    active, peak, lock = [0], [0], threading.Lock()

    def detect(*_):
        with lock:
            active[0] += 1
            peak[0] = max(peak[0], active[0])
        time.sleep(0.2)  # one at a time this would be 5 fps
        with lock:
            active[0] -= 1
        return {"boxes": []}

    t = tracker(detect, in_flight=4)
    t0 = time.monotonic()
    n = sum(1 for f in t.stream(frames(24)) if t.update(f.image) == [])
    assert n == 24 and peak[0] == 4
    assert 24 / (time.monotonic() - t0) > 12


def test_rate_limit_is_respected() -> None:
    t = tracker(lambda *_: {"boxes": []}, max_fps=20.0)
    t0 = time.monotonic()
    assert sum(1 for _ in t.stream(frames(12))) == 12
    assert time.monotonic() - t0 >= 0.5


def test_failed_and_late_frames_are_left_out_and_a_reconnect_is_not_lost() -> None:
    def detect(jpeg, *_):
        v = brightness(jpeg)
        if v == 3:
            raise ConnectionError("lost")
        if v == 5:
            time.sleep(0.6)
        return {"boxes": []}

    t = tracker(detect, timeout=0.3)
    got = list(t.stream(frames(12, restart_at=3)))
    assert [f.index for f in got] == [0, 1, 2, 4, 6, 7, 8, 9, 10, 11] and t.failed == 2
    assert [f.index for f in got if f.restarted] == [4]


def test_session_limit_stops_the_worker() -> None:
    t = tracker(lambda *_: {"boxes": []}, max_fps=50.0, max_minutes=0.2 / 60)
    with pytest.raises(SessionLimitReached):
        for f in t.stream(frames(10_000)):
            t.update(f.image)


def test_closing_the_stream_releases_the_source() -> None:
    closed = threading.Event()

    def source():
        try:
            yield from frames(10_000)
        finally:
            closed.set()

    t = tracker(lambda *_: {"boxes": []}, max_fps=100.0)
    gen = t.stream(source())
    next(gen)
    gen.close()
    assert closed.wait(2.0)


def test_update_without_stream_asks_directly() -> None:
    t = tracker(lambda *_: {"boxes": [[1, 2, 3, 4, 0.8, 0]]})
    assert t.update(np.zeros((48, 64, 3), np.uint8))[0].box == (1.0, 2.0, 3.0, 4.0)


def test_remote_backend_is_opt_in() -> None:
    assert DetectorConfig().backend == "local"
