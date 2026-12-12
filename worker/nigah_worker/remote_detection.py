"""Detection on another machine, tracking here.

Only detection leaves this computer. ByteTrack (same settings file), the zone rule and the alerts run locally, so
they behave exactly as with the local detector. Several frames travel at once, which keeps the analysed frame rate
independent of the network delay; results are always used in capture order.

A frame whose result fails or takes longer than `timeout` is left out (counted in `failed`), never guessed.
"""

import logging
import threading
import time
from collections import deque
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor

import cv2
import numpy as np

from .detection import TrackedPerson
from .sources import Frame

log = logging.getLogger(__name__)

Detect = Callable[[bytes, float, float, int], dict]


class SessionLimitReached(RuntimeError):
    """The paid GPU session used up its time allowance."""


class RemoteDetectionTracker:
    """A PersonTracker whose detections come from `detect`. Wrap the source with `stream()` to send ahead."""

    def __init__(self, detect: Detect, tracker_yaml: str, confidence: float = 0.35, iou: float = 0.5, image_size: int = 640,
                 in_flight: int = 4, max_fps: float = 15.0, jpeg_quality: int = 90, timeout: float = 2.0,
                 max_minutes: float = 15.0, name: str = "remote", make_tracker: Callable | None = None) -> None:
        self._detect, self._name = detect, name
        self._conf, self._iou, self._imgsz = confidence, iou, image_size
        self._in_flight, self._interval = in_flight, 1.0 / max_fps
        self._quality, self._timeout = jpeg_quality, timeout
        self._deadline = time.monotonic() + max_minutes * 60
        self._max_minutes = max_minutes
        self._tracker = (make_tracker or _bytetrack)(tracker_yaml)
        self._ready: tuple[int, np.ndarray] | None = None
        self._pool = ThreadPoolExecutor(max_workers=in_flight, thread_name_prefix="remote-detect")
        self.failed = 0
        self.sent_bytes = 0
        self.round_trip_ms: deque[float] = deque(maxlen=20_000)
        self.infer_ms: deque[float] = deque(maxlen=20_000)

    # ---- PersonTracker
    def update(self, frame: np.ndarray) -> list[TrackedPerson]:
        ready, self._ready = self._ready, None
        boxes = ready[1] if ready is not None and ready[0] == id(frame) else self._call(frame)
        boxes = boxes[boxes[:, 4] >= self._conf]
        return self._tracker(boxes, frame)

    def reset(self) -> None:
        self._tracker.reset()

    def describe(self) -> str:
        return f"{self._name} (conf {self._conf}, up to {self._in_flight} frames in flight, at most {1 / self._interval:g} fps)"

    def close(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)

    # ---- sending ahead
    def stream(self, frames: Iterable[Frame]) -> Iterator[Frame]:
        """Yield frames in order once their detections are here. The caller passes each one to update() next."""
        cond = threading.Condition()
        waiting: deque[tuple[Frame, Future, float]] = deque()
        done, quit_ = threading.Event(), threading.Event()
        failure: list[BaseException] = []

        def send() -> None:
            gen = iter(frames)
            next_at = 0.0
            try:
                while not quit_.is_set():
                    with cond:  # take the newest frame only when there is room for it, so nothing queues up
                        cond.wait_for(lambda: len(waiting) < self._in_flight or quit_.is_set())
                    pause = next_at - time.monotonic()
                    if pause > 0:
                        quit_.wait(pause)
                    if quit_.is_set():
                        break
                    if time.monotonic() > self._deadline:
                        raise SessionLimitReached(f"GPU session limit of {self._max_minutes:g} minutes reached")
                    frame = next(gen, None)
                    if frame is None:
                        break
                    now = time.monotonic()
                    next_at = max(next_at + self._interval, now)
                    with cond:
                        waiting.append((frame, self._pool.submit(self._call, frame.image), now))
                        cond.notify_all()
            except BaseException as e:  # noqa: BLE001 - raised again in the pipeline thread
                failure.append(e)
            finally:
                close = getattr(gen, "close", None)
                if close:
                    close()
                done.set()
                with cond:
                    cond.notify_all()

        sender = threading.Thread(target=send, name="remote-sender", daemon=True)
        sender.start()
        restart_pending = False
        try:
            while True:
                with cond:
                    cond.wait_for(lambda: waiting or done.is_set())
                    if not waiting:
                        break
                    frame, future, sent_at = waiting[0]
                restart_pending |= frame.restarted
                try:
                    boxes = future.result(timeout=max(0.0, sent_at + self._timeout - time.monotonic()))
                except Exception as e:  # noqa: BLE001 - network, timeout or remote error: leave this frame out
                    boxes = None
                    self.failed += 1
                    if self.failed <= 3 or self.failed % 50 == 0:
                        log.warning("No detections for frame %d (%s: %s); %d frames left out so far",
                                    frame.index, type(e).__name__, e, self.failed)
                with cond:
                    waiting.popleft()
                    cond.notify_all()
                if boxes is None:
                    continue
                if restart_pending and not frame.restarted:
                    frame = Frame(frame.image, frame.index, frame.captured_at, True)
                restart_pending = False
                self._ready = (id(frame.image), boxes)
                yield frame
            if failure:
                raise failure[0]
        finally:
            quit_.set()
            with cond:
                cond.notify_all()
            sender.join(timeout=8.0)

    def _call(self, image: np.ndarray) -> np.ndarray:
        ok, jpeg = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, self._quality])
        if not ok:
            raise ValueError("could not encode the frame")
        data = jpeg.tobytes()
        t0 = time.perf_counter()
        res = self._detect(data, self._conf, self._iou, self._imgsz)
        self.round_trip_ms.append((time.perf_counter() - t0) * 1000)
        self.infer_ms.append(float(res.get("infer_ms", 0.0)))
        self.sent_bytes += len(data)
        return np.asarray(res["boxes"], np.float32).reshape(-1, 6)


class _bytetrack:
    """The same Ultralytics tracker that model.track() uses, fed with boxes directly."""

    def __init__(self, yaml: str) -> None:
        from ultralytics.trackers.track import TRACKER_MAP

        from .evaluation import load_tracker_cfg

        cfg = load_tracker_cfg(yaml, {})
        if getattr(cfg, "with_reid", False):
            raise ValueError(f"{yaml} uses ReID features, which remote detection does not provide")
        self._tracker = TRACKER_MAP[cfg.tracker_type](args=cfg)
        self._tracker.reset()

    def __call__(self, boxes: np.ndarray, frame: np.ndarray) -> list[TrackedPerson]:
        from ultralytics.engine.results import Boxes

        tracks = self._tracker.update(Boxes(boxes, frame.shape[:2]), frame)
        return [TrackedPerson(int(t[4]), (float(t[0]), float(t[1]), float(t[2]), float(t[3])), float(t[5])) for t in tracks]

    def reset(self) -> None:
        self._tracker.reset()
