"""Live outputs that must never slow detection or alerts:

* DetectionPublisher - sends the people found in every analysed frame to the API, which relays them to dashboards
  that draw boxes over the live video. A few sends may overlap, so a distant API (0.3 s per reply) still gets
  every frame; when all are busy the older waiting frame is dropped, so a slow API never builds a backlog.
* EvidenceUploader - uploads the analysed frame that triggered an alert (zone and boxes drawn in) as the alert's
  snapshot. The event itself is published first and carries the snapshot's address; the upload follows on this
  thread with a few retries, and a local copy is kept.
"""

import logging
import queue
import threading
import time
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import numpy as np

from .detection import TrackedPerson
from .events import utc_rfc3339
from .preview import encode_preview
from .zones import Zone

log = logging.getLogger("nigah_worker.live")

FAILURE_LOG_EVERY_SECONDS = 30.0


def detection_payload(frame_index: int, captured_at: datetime, analysed_at: datetime, width: int, height: int,
                      people: list[TrackedPerson], inside: set[int], zones: Sequence[Zone] = ()) -> dict[str, Any]:
    """contracts: backend schemas/live.py DetectionFrame. Boxes are normalised to 0..1 so any video size can use them."""
    def norm(v: float, size: int) -> float:
        return round(min(max(v / size, 0.0), 1.0), 5)

    return {
        "frame_index": frame_index,
        "captured_at": utc_rfc3339(captured_at),
        "analysed_at": utc_rfc3339(analysed_at),
        "width": width,
        "height": height,
        "people": [{"track_id": p.track_id,
                    "box": [norm(p.box[0], width), norm(p.box[1], height), norm(p.box[2], width), norm(p.box[3], height)],
                    "score": round(min(max(p.score, 0.0), 1.0), 4),
                    "in_zone": p.track_id in inside} for p in people],
        "zones": [{"id": z.id, "name": z.name, "points": [[x, y] for x, y in z.points]} for z in zones],
    }


class _RateLimitedLog:
    def __init__(self, what: str) -> None:
        self._what = what
        self._last = 0.0
        self.failed = 0

    def failure(self, error: str) -> None:
        self.failed += 1
        now = time.monotonic()
        if self.failed == 1 or now - self._last >= FAILURE_LOG_EVERY_SECONDS:
            log.warning("%s failed (%s); detection and alerts continue. %d failure(s) so far.", self._what, error, self.failed)
            self._last = now


class DetectionPublisher:
    def __init__(self, base_url: str, worker_key: str, camera_id: str, timeout: float = 2.0,
                 transport: httpx.BaseTransport | None = None, max_in_flight: int = 6) -> None:
        if not worker_key:
            raise ValueError("NIGAHSENSE_WORKER_KEY is empty; the API will refuse detections without it.")
        self._client = httpx.Client(base_url=base_url.rstrip("/"), timeout=timeout, transport=transport,
                                    headers={"X-Worker-Key": worker_key, "User-Agent": "nigahsense-worker/0.1"})
        self._path = f"/v1/worker/cameras/{camera_id}/detections"
        self._cond = threading.Condition()
        self._pending: dict[str, Any] | None = None
        self._closing = False
        self._max_in_flight = max_in_flight
        self._threads: list[threading.Thread] = []
        self._errors = _RateLimitedLog("Sending detections to the API")
        self.sent = 0
        self.dropped = 0

    @property
    def failed(self) -> int:
        return self._errors.failed

    def submit(self, payload: dict[str, Any]) -> None:
        with self._cond:
            if self._pending is not None:
                self.dropped += 1
            self._pending = payload
            self._cond.notify()

    def start(self) -> None:
        self._threads = [threading.Thread(target=self._run, name=f"detections-sender-{i}", daemon=True)
                         for i in range(self._max_in_flight)]
        for t in self._threads:
            t.start()

    def _run(self) -> None:
        while True:
            with self._cond:
                self._cond.wait_for(lambda: self._closing or self._pending is not None)
                if self._closing:
                    return
                item, self._pending = self._pending, None
            self.send_once(item)

    def send_once(self, payload: dict[str, Any]) -> bool:
        try:
            r = self._client.put(self._path, json=payload)
            if r.status_code == 204:
                with self._cond:
                    self.sent += 1
                return True
            self._errors.failure(f"HTTP {r.status_code}")
        except httpx.HTTPError as e:
            self._errors.failure(str(e) or type(e).__name__)
        return False

    def close(self, timeout: float = 3.0) -> None:
        with self._cond:
            self._closing = True
            self._cond.notify_all()
        deadline = time.monotonic() + timeout
        for t in self._threads:
            t.join(max(0.0, deadline - time.monotonic()))
        self._client.close()


@dataclass(frozen=True)
class _Snapshot:
    camera_id: str
    event_id: str
    image: np.ndarray
    captured_at: datetime


def evidence_uri(camera_id: str, event_id: str) -> str:
    return f"evidence/{camera_id}/{event_id}.jpg"


def snapshot_ref(camera_id: str, event_id: str, captured_at: datetime) -> dict[str, str]:
    """The event's `evidence` field (contracts/vision-event.v1.schema.json): where its snapshot will be uploaded."""
    return {"kind": "snapshot", "uri": evidence_uri(camera_id, event_id), "captured_at": utc_rfc3339(captured_at)}


class EvidenceUploader:
    RETRY_DELAYS = (1.0, 2.0, 4.0, 8.0, 15.0)

    def __init__(self, base_url: str, worker_key: str, max_width: int = 640, jpeg_quality: int = 80,
                 save_dir: str | None = "runtime/evidence", timeout: float = 10.0,
                 transport: httpx.BaseTransport | None = None, sleep=time.sleep) -> None:
        if not worker_key:
            raise ValueError("NIGAHSENSE_WORKER_KEY is empty; the API will refuse evidence without it.")
        self._client = httpx.Client(base_url=base_url.rstrip("/"), timeout=timeout, transport=transport,
                                    headers={"X-Worker-Key": worker_key, "User-Agent": "nigahsense-worker/0.1"})
        self._max_width = max_width
        self._quality = jpeg_quality
        self._save_dir = Path(save_dir) if save_dir else None
        self._queue: queue.Queue[_Snapshot | None] = queue.Queue(maxsize=100)
        self._thread: threading.Thread | None = None
        self._sleep = sleep
        self._closing = threading.Event()
        self.sent = 0
        self.failed = 0

    def submit(self, camera_id: str, event_id: str, image: np.ndarray, captured_at: datetime) -> None:
        """Queue an alert snapshot. `image` must not be modified afterwards. Never blocks."""
        try:
            self._queue.put_nowait(_Snapshot(camera_id, event_id, image, captured_at))
        except queue.Full:
            self.failed += 1
            log.warning("Evidence queue full; snapshot for event %s not uploaded", event_id)

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="evidence-uploader", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while True:
            item = self._queue.get()
            if item is None:
                return
            self.upload(item)

    def upload(self, item: _Snapshot) -> bool:
        body = encode_preview(item.image, self._max_width, self._quality)
        if self._save_dir:
            try:
                self._save_dir.mkdir(parents=True, exist_ok=True)
                (self._save_dir / f"{item.event_id}.jpg").write_bytes(body)
            except OSError as e:
                log.warning("Could not keep a local copy of the snapshot: %s", e)
        path = f"/v1/worker/{evidence_uri(item.camera_id, item.event_id)}"
        headers = {"Content-Type": "image/jpeg", "X-Captured-At": utc_rfc3339(item.captured_at)}
        error = ""
        for attempt, delay in enumerate((0.0, *self.RETRY_DELAYS)):
            if delay:
                if self._closing.is_set():
                    break
                self._sleep(delay)
            try:
                r = self._client.put(path, content=body, headers=headers)
                if r.status_code in (200, 201):
                    self.sent += 1
                    return True
                error = f"HTTP {r.status_code}"
                if r.status_code in (400, 401, 403, 404, 413, 415, 422):
                    break  # will not succeed by retrying
            except httpx.HTTPError as e:
                error = str(e) or type(e).__name__
        self.failed += 1
        log.warning("Snapshot for event %s not uploaded (%s); the alert itself was sent%s", item.event_id, error,
                    f"; local copy in {self._save_dir}" if self._save_dir else "")
        return False

    def close(self, timeout: float = 15.0) -> None:
        """Let queued snapshots upload (each tries once more at most), then stop."""
        self._closing.set()
        self._queue.put(None)
        if self._thread:
            self._thread.join(timeout)
        self._client.close()
