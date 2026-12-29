"""Video sources. Each yields `Frame`s with a UTC timestamp; detection code never opens video itself.

* FileSource   - recorded video (primary input for the first milestone). Optional real-time pacing
                 and looping. Timestamps = run start time + position in the video.
* WebcamSource - local camera by index. Timestamp = wall clock when the frame was read.
* RtspSource   - network camera. Reconnects with exponential backoff after open/read failures.
* LatestFrameReader - wraps a live source so detection always gets the newest frame (no backlog). Used for
                 webcam and RTSP unless source.latest_frame_only = false.
"""

import logging
import os
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import cv2
import numpy as np

from .config import SourceConfig

log = logging.getLogger("nigah_worker.sources")


class SourceError(RuntimeError):
    """The source cannot be opened or has failed for good."""


@dataclass(frozen=True)
class Frame:
    image: np.ndarray
    index: int  # frame number since the source (re)started
    captured_at: datetime  # UTC
    restarted: bool = False  # True on the first frame after a loop or reconnect (trackers should reset)


class FileSource:
    def __init__(self, path: str, realtime: bool = True, loop: bool = False, stop: threading.Event | None = None) -> None:
        self.path = Path(path)
        if not self.path.is_file():
            raise SourceError(f"Video file not found: {self.path}")
        self.realtime = realtime
        self.loop = loop
        self._stop = stop or threading.Event()
        self.fps = 0.0
        self.describe = f"file {self.path}"

    def frames(self) -> Iterator[Frame]:
        start = datetime.now(UTC)
        offset = timedelta(0)
        first = True
        index = 0
        while not self._stop.is_set():
            cap = cv2.VideoCapture(str(self.path))
            if not cap.isOpened():
                raise SourceError(f"OpenCV could not open video (unsupported codec or damaged file): {self.path}")
            self.fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
            frame_period = 1.0 / self.fps
            wall0 = time.monotonic()
            pass_frames = 0
            restarted = not first
            try:
                while not self._stop.is_set():
                    ok, img = cap.read()
                    if not ok:
                        break  # end of video
                    position = timedelta(seconds=pass_frames * frame_period)
                    if self.realtime:
                        lag = position.total_seconds() - (time.monotonic() - wall0)
                        if lag > 0:
                            self._stop.wait(lag)
                    captured = min(start + offset + position, datetime.now(UTC))  # never in the future
                    yield Frame(img, index, captured, restarted)
                    restarted = False
                    index += 1
                    pass_frames += 1
            finally:
                cap.release()
            if pass_frames == 0:
                raise SourceError(f"Video has no readable frames: {self.path}")
            first = False
            offset += timedelta(seconds=pass_frames * frame_period)
            if self._stop.is_set():
                log.info("Stopped after %d frames", index)
                return
            if not self.loop:
                log.info("End of video after %d frames", index)
                return
            log.info("End of video; looping")


class _LiveSource:
    """Shared reconnect logic for webcam and RTSP."""

    def __init__(self, cfg: SourceConfig, stop: threading.Event | None = None) -> None:
        self.cfg = cfg
        self._stop = stop or threading.Event()
        self.fps = 0.0
        self.describe = "live"

    def _open(self) -> cv2.VideoCapture:
        raise NotImplementedError

    def frames(self) -> Iterator[Frame]:
        index = 0
        attempts = 0
        delay = self.cfg.reconnect_initial_seconds
        restarted = False
        while not self._stop.is_set():
            cap = self._open()
            if not cap.isOpened():
                cap.release()
                attempts += 1
                if self.cfg.max_reconnect_attempts and attempts >= self.cfg.max_reconnect_attempts:
                    raise SourceError(f"Could not open {self.describe} after {attempts} attempts")
                log.warning("Could not open %s; retrying in %.1fs (attempt %d)", self.describe, delay, attempts)
                self._stop.wait(delay)
                delay = min(delay * 2, self.cfg.reconnect_max_seconds)
                continue
            log.info("Opened %s", self.describe)
            self.fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
            attempts = 0
            delay = self.cfg.reconnect_initial_seconds
            failures = 0
            try:
                while not self._stop.is_set():
                    ok, img = cap.read()
                    if not ok:
                        failures += 1
                        if failures >= self.cfg.max_consecutive_read_failures:
                            log.warning("%s stopped delivering frames; reconnecting", self.describe)
                            break
                        self._stop.wait(0.05)
                        continue
                    failures = 0
                    yield Frame(img, index, datetime.now(UTC), restarted)
                    restarted = False
                    index += 1
            finally:
                cap.release()
            restarted = True


class WebcamSource(_LiveSource):
    def __init__(self, cfg: SourceConfig, stop: threading.Event | None = None) -> None:
        super().__init__(cfg, stop)
        self.describe = f"webcam {cfg.device_index}"

    def _open(self) -> cv2.VideoCapture:
        backend = cv2.CAP_DSHOW if os.name == "nt" else cv2.CAP_ANY  # DirectShow opens faster on Windows
        return cv2.VideoCapture(self.cfg.device_index, backend)


class RtspSource(_LiveSource):
    def __init__(self, cfg: SourceConfig, stop: threading.Event | None = None) -> None:
        super().__init__(cfg, stop)
        url = os.environ.get(cfg.url_env, "")
        if not url:
            raise SourceError(f"RTSP source selected but environment variable {cfg.url_env} is empty")
        self._url = url
        self.describe = f"rtsp camera ({_redact(url)})"

    def _open(self) -> cv2.VideoCapture:
        # TCP transport and a 5 s open/read timeout avoid hanging forever on a dead camera.
        os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
        # One decoder thread: FFmpeg's default (one per CPU) holds back a frame per extra thread, which made every
        # frame about 100 ms late on a 4-CPU laptop and put the dashboard's boxes behind the people.
        return cv2.VideoCapture(self._url, cv2.CAP_FFMPEG, [
            cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 5000, cv2.CAP_PROP_READ_TIMEOUT_MSEC, 5000, cv2.CAP_PROP_N_THREADS, 1,
        ])


class HttpSource(_LiveSource):
    """HTTP/MJPEG camera source with the same reconnect policy as RTSP."""

    def __init__(
        self,
        cfg: SourceConfig,
        stop: threading.Event | None = None,
        url: str | None = None,
    ) -> None:
        super().__init__(cfg, stop)
        self._url = url or os.environ.get(cfg.url_env, "")
        if not self._url:
            raise SourceError(
                f"HTTP source selected but environment variable "
                f"{cfg.url_env} is empty"
            )
        self.describe = f"HTTP camera ({_redact(self._url)})"

    def _open(self) -> cv2.VideoCapture:
        return cv2.VideoCapture(
            self._url,
            cv2.CAP_FFMPEG,
            [
                cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 5000,
                cv2.CAP_PROP_READ_TIMEOUT_MSEC, 5000,
            ],
        )


class LatestFrameReader:
    """Reads a live camera on its own thread and gives the pipeline only the newest frame.

    A camera keeps sending frames (about 30 per second) while detection takes far longer per frame (about 0.3 s on
    the i5-6200U). Reading frames in order then builds a backlog that grows by roughly 0.9 s every second until the
    stream breaks. Here the reader thread keeps up with the camera and keeps just the newest frame; when the
    pipeline asks for the next frame it gets the newest one, and any frame it had no time for is skipped (counted
    in `skipped`). Each frame's `captured_at` is when this thread received it, which the dashboard uses to match
    boxes to the live video. A reconnect is still reported (`restarted`) even if that exact frame was skipped.
    """

    def __init__(self, source: "WebcamSource | RtspSource | HttpSource", stop: threading.Event | None = None, report_every_seconds: float = 30.0) -> None:
        self._source = source
        self._stop = stop or threading.Event()
        self._report_every = report_every_seconds
        self.describe = f"{source.describe} (newest frame only)"
        self.received = 0  # frames delivered by the camera
        self.skipped = 0  # frames replaced by a newer one before the pipeline took them

    @property
    def fps(self) -> float:
        return self._source.fps

    def frames(self) -> Iterator[Frame]:
        cond = threading.Condition()
        latest: list[Frame | None] = [None]
        restart_pending = [False]
        finished = threading.Event()
        quit_reader = threading.Event()
        failure: list[BaseException] = []

        def read() -> None:
            gen = self._source.frames()
            try:
                for f in gen:
                    with cond:
                        if latest[0] is not None:
                            self.skipped += 1
                            restart_pending[0] |= latest[0].restarted
                        latest[0] = f
                        self.received += 1
                        cond.notify()
                    if quit_reader.is_set():
                        break
            except BaseException as e:  # noqa: BLE001 - handed to the pipeline thread below
                failure.append(e)
            finally:
                gen.close()  # releases the camera (the live source closes its capture in a finally block)
                finished.set()
                with cond:
                    cond.notify()

        reader = threading.Thread(target=read, name="frame-reader", daemon=True)
        reader.start()
        t_report, received0, taken = time.monotonic(), 0, 0
        try:
            while not self._stop.is_set():
                with cond:
                    while latest[0] is None and not finished.is_set() and not self._stop.is_set():
                        cond.wait(0.2)
                    frame, latest[0] = latest[0], None
                    restart, restart_pending[0] = restart_pending[0], False
                if frame is None:
                    if finished.is_set():
                        break
                    continue
                if restart and not frame.restarted:
                    frame = Frame(frame.image, frame.index, frame.captured_at, True)
                taken += 1
                now = time.monotonic()
                if now - t_report >= self._report_every:
                    span = now - t_report
                    log.info("Camera delivered %.1f fps; analysed %.1f fps (newest frame each time, %d skipped so far)",
                             (self.received - received0) / span, taken / span, self.skipped)
                    t_report, received0, taken = now, self.received, 0
                yield frame
            if failure:
                raise failure[0]
        finally:
            quit_reader.set()
            reader.join(timeout=7.0)  # a blocked RTSP read times out after 5 s


def _redact(url: str) -> str:
    """rtsp://user:pass@host/x -> rtsp://***@host/x, so credentials never reach logs."""
    if "@" in url and "://" in url:
        scheme, rest = url.split("://", 1)
        return f"{scheme}://***@{rest.split('@', 1)[1]}"
    return url


def open_source(
    cfg: SourceConfig,
    stop: threading.Event | None = None,
    http_url: str | None = None,
) -> FileSource | WebcamSource | RtspSource | HttpSource | LatestFrameReader:
    if cfg.type == "file":
        return FileSource(cfg.path or "", realtime=cfg.realtime, loop=cfg.loop, stop=stop)

    if cfg.type == "webcam":
        live = WebcamSource(cfg, stop)
    elif cfg.type == "http":
        live = HttpSource(cfg, stop, url=http_url)
    else:
        live = RtspSource(cfg, stop)

    return LatestFrameReader(live, stop) if cfg.latest_frame_only else live
