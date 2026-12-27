"""Registered People, camera side: face samples of the tracked person who entered a zone, for the API to compare.

What counts as evidence for one entry:
  * faces found inside the head area of THAT tracked person's box, on the zone camera's own frames, during the few
    seconds after the entry (the alert has already been sent; nothing here can delay it);
  * a face whose centre is also inside another person's box is not used: two people too close to tell apart;
  * up to MAX_SAMPLES, best first (largest, clearest).
The worker never sees enrolled templates or names: it sends embeddings, the face's size and one face crop, and the API
decides (backend/app/services/people.py). It looks for faces only while the API says this owner has someone enrolled.

Models: OpenCV's YuNet detector and SFace embedding, the same files as the API (FACE_MODEL_DIR; not in the repository).
"""

import base64
import logging
import queue
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import numpy as np

from .detection import TrackedPerson
from .events import utc_rfc3339
from .rules import ZoneEntry

log = logging.getLogger("nigah_worker.faces")

FACE_MODEL = "yunet_2023mar+sface_2021dec"
DETECTOR_FILE = "face_detection_yunet_2023mar.onnx"
EMBEDDER_FILE = "face_recognition_sface_2021dec.onnx"
WINDOW = timedelta(seconds=4)  # look this long after the entry
SAMPLE_EVERY = timedelta(seconds=0.2)
LOST_AFTER = timedelta(seconds=1)
MAX_SAMPLES = 3
GOOD_WIDTH = 60  # px across the face: with MAX_SAMPLES this good, stop early
Box = tuple[float, float, float, float]


@dataclass
class Face:
    x: float  # in pixels of the frame
    y: float
    w: float
    h: float
    score: float
    raw: np.ndarray  # YuNet's row, in frame pixels: needed to align the crop


class FaceModels:
    """YuNet + SFace, loaded on first use. Not thread-safe: one per camera thread."""

    def __init__(self, model_dir: str | Path) -> None:
        self.dir = Path(model_dir)
        for name in (DETECTOR_FILE, EMBEDDER_FILE):
            if not (self.dir / name).is_file():
                raise FileNotFoundError(f"{name} not found in {self.dir}")
        self._det = self._rec = None

    def _load(self) -> None:
        import cv2

        if self._det is None:
            self._det = cv2.FaceDetectorYN.create(str(self.dir / DETECTOR_FILE), "", (320, 320), 0.6)
            self._rec = cv2.FaceRecognizerSF.create(str(self.dir / EMBEDDER_FILE), "")

    def detect(self, image: np.ndarray, region: Box) -> list[Face]:
        """Faces inside `region` of the frame. Small regions are enlarged first: YuNet misses faces under ~20 px."""
        import cv2

        self._load()
        h, w = image.shape[:2]
        x1, y1, x2, y2 = max(0, int(region[0])), max(0, int(region[1])), min(w, int(region[2])), min(h, int(region[3]))
        if x2 - x1 < 12 or y2 - y1 < 12:
            return []
        crop = image[y1:y2, x1:x2]
        scale = 2.0 if max(crop.shape[:2]) < 200 else 1.0
        if scale != 1.0:
            crop = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        self._det.setInputSize((crop.shape[1], crop.shape[0]))
        _, found = self._det.detect(crop)
        out = []
        for f in [] if found is None else found:
            raw = f.copy()  # x, y, w, h, then five landmarks (x, y), then the score
            raw[:14] = raw[:14] / scale
            raw[[0, 4, 6, 8, 10, 12]] += x1  # positions move with the crop; width and height do not
            raw[[1, 5, 7, 9, 11, 13]] += y1
            out.append(Face(float(raw[0]), float(raw[1]), float(raw[2]), float(raw[3]), float(raw[14]), raw))
        return out

    def embed(self, image: np.ndarray, face: Face) -> tuple[list[float], bytes]:
        import cv2

        self._load()
        aligned = self._rec.alignCrop(image, face.raw)
        v = self._rec.feature(aligned).flatten().astype(float)
        v = v / (np.linalg.norm(v) or 1.0)
        ok, jpg = cv2.imencode(".jpg", aligned, [cv2.IMWRITE_JPEG_QUALITY, 85])
        return [round(float(x), 6) for x in v], jpg.tobytes() if ok else b""


def head_region(box: Box) -> Box:
    """Where a face can be in a person's box: the top part, a little wider than the box."""
    x1, y1, x2, y2 = box
    bw, bh = x2 - x1, y2 - y1
    return (x1 - 0.1 * bw, y1 - 0.05 * bh, x2 + 0.1 * bw, y1 + 0.45 * bh)


def _inside(x: float, y: float, b: Box) -> bool:
    return b[0] <= x <= b[2] and b[1] <= y <= b[3]


@dataclass
class _Sample:
    embedding: list[float]
    width: int
    score: float
    at: datetime
    crop: bytes

    @property
    def quality(self) -> float:
        return self.width * self.score


@dataclass
class _Pending:
    session: str
    track_id: int
    started: datetime
    events: list[tuple[ZoneEntry, dict[str, Any]]] = field(default_factory=list)
    samples: list[_Sample] = field(default_factory=list)
    last_seen: datetime | None = None
    next_look: datetime | None = None
    overlaps: int = 0
    small: int = 0


class FaceEvidence:
    """Pure logic: frames in, one report per entry out through `send(body)`."""

    def __init__(self, send: Callable[[dict[str, Any]], None], models: Any) -> None:
        self._send, self._models = send, models
        self._pending: dict[int, _Pending] = {}
        self._session = ""
        self.reports = 0

    @property
    def busy(self) -> bool:
        return bool(self._pending)

    def observe(self, image: np.ndarray | None, people: list[TrackedPerson], now: datetime, width: int, height: int, session: str,
                entries: list[tuple[ZoneEntry, dict[str, Any]]]) -> None:
        """`image` may be None on frames that only update where people are."""
        if session != self._session:  # track numbers started again: what is pending cannot be finished
            for p in list(self._pending.values()):
                self._finish(p, lost=True)
            self._session = session
        for entry, event in entries:
            p = self._pending.get(entry.track_id)
            if p is None:
                p = self._pending[entry.track_id] = _Pending(session, entry.track_id, now)
            p.events.append((entry, event))
        boxes = {q.track_id: q.box for q in people}
        for p in list(self._pending.values()):
            box = boxes.get(p.track_id)
            if box is None:
                if p.last_seen is None or now - p.last_seen > LOST_AFTER:
                    self._finish(p, lost=True)
                continue
            p.last_seen = now
            if image is not None and (p.next_look is None or now >= p.next_look):
                p.next_look = now + SAMPLE_EVERY
                self._look(p, image, box, [b for t, b in boxes.items() if t != p.track_id], now)
            good = [s for s in p.samples if s.width >= GOOD_WIDTH]
            if now - p.started >= WINDOW or len(good) >= MAX_SAMPLES:
                self._finish(p, lost=False)

    def _look(self, p: _Pending, image: np.ndarray, box: Box, others: list[Box], now: datetime) -> None:
        faces = [f for f in self._models.detect(image, head_region(box)) if _inside(f.x + f.w / 2, f.y + f.h / 2, box)]
        alone = []
        for f in faces:
            cx, cy = f.x + f.w / 2, f.y + f.h / 2
            if any(_inside(cx, cy, o) for o in others):
                p.overlaps += 1  # this face could be the other person's
            else:
                alone.append(f)
        if not alone:
            return
        if len(alone) > 1:  # two faces in one person's head area: not safe to pick one
            p.overlaps += 1
            return
        f = alone[0]
        embedding, crop = self._models.embed(image, f)
        p.samples.append(_Sample(embedding, int(round(f.w)), round(f.score, 4), now, crop))
        p.samples = sorted(p.samples, key=lambda s: s.quality, reverse=True)[:MAX_SAMPLES]

    def _finish(self, p: _Pending, lost: bool) -> None:
        self._pending.pop(p.track_id, None)
        if p.samples:
            outcome = "faces"
        elif p.overlaps:
            outcome = "people_overlap"
        else:
            outcome = "track_lost" if lost and p.last_seen is None else "no_face"
        best = p.samples[0] if p.samples else None
        for entry, event in p.events:
            self._send({
                "event_id": event["event_id"], "idempotency_key": event["idempotency_key"], "zone_id": entry.zone_id, "session": p.session,
                "track_id": entry.track_id, "occurred_at": event["occurred_at"], "outcome": outcome, "model": FACE_MODEL,
                "faces": [{"embedding": s.embedding, "width_px": s.width, "score": min(1.0, max(0.0, s.score)), "seen_at": utc_rfc3339(s.at)}
                          for s in p.samples],
                "crop_jpeg_b64": base64.b64encode(best.crop).decode() if best and best.crop and len(best.crop) < 44_000 else None,
            })
            self.reports += 1


class FaceEvidenceService:
    """Asks the API whether to look for faces and runs FaceEvidence on its own thread, so face work never slows the
    pipeline (and so never delays the next alert). The pipeline hands over a frame copy only every SAMPLE_EVERY while
    an entry is pending, and box positions in between."""

    RETRY_DELAYS = (1.0, 3.0, 10.0)

    def __init__(self, base_url: str, worker_key: str, camera_id: str, model_dir: str | Path, poll_seconds: float = 60.0, timeout: float = 30.0,
                 transport: httpx.BaseTransport | None = None, models: Any = None) -> None:
        self._client = httpx.Client(base_url=base_url.rstrip("/"), timeout=timeout, transport=transport,
                                    headers={"X-Worker-Key": worker_key, "User-Agent": "nigahsense-worker/0.1"})
        self._path = f"/v1/worker/cameras/{camera_id}/identity"
        self._poll = poll_seconds
        self._queue: queue.Queue[dict[str, Any] | None] = queue.Queue(maxsize=200)
        self._frames: queue.Queue[tuple | None] = queue.Queue(maxsize=64)
        self._next_copy: datetime | None = None
        self._busy_until: datetime | None = None
        self.dropped = 0
        self._stop = threading.Event()
        self.enabled = False
        self.evidence = FaceEvidence(self._enqueue, models or FaceModels(model_dir))
        self.sent = self.failed = 0
        self._threads: list[threading.Thread] = []

    def observe(self, image: np.ndarray, people: list[TrackedPerson], now: datetime, width: int, height: int, session: str,
                entries: list[tuple[ZoneEntry, dict[str, Any]]]) -> None:
        """Called on the pipeline thread after the alerts were handed over. Cheap: at most a frame copy every 0.2 s."""
        if entries:  # the face thread may not have seen them yet, so keep feeding it until the window can have ended
            self._busy_until = now + WINDOW + LOST_AFTER + SAMPLE_EVERY
        if not self.enabled or not (entries or (self._busy_until and now <= self._busy_until) or self.evidence.busy):
            return
        copy = None
        if entries or self._next_copy is None or now >= self._next_copy:
            copy, self._next_copy = image.copy(), now + SAMPLE_EVERY
        try:
            self._frames.put((copy, list(people), now, width, height, session, list(entries)), block=bool(entries), timeout=0.05)
        except queue.Full:
            self.dropped += 1  # a lost entry here means no identity note for it; the alert stands

    def _face_loop(self) -> None:
        while (item := self._frames.get()) is not None:
            try:
                self.evidence.observe(*item)
            except Exception:  # noqa: BLE001 - a bad frame must not end the loop
                log.exception("Face evidence failed on a frame; alerts are not affected")

    def _enqueue(self, body: dict[str, Any]) -> None:
        try:
            self._queue.put_nowait(body)
        except queue.Full:
            self.failed += 1  # that entry shows no identity note; the alert stands

    def refresh(self) -> None:
        try:
            r = self._client.get(self._path)
            if r.status_code == 404:  # an API without Registered People
                self.enabled = False
            elif r.status_code == 200:
                d = r.json()
                self.enabled = bool(d.get("enabled")) and d.get("model") == FACE_MODEL
        except (httpx.HTTPError, ValueError) as e:
            log.warning("Face matching setting not refreshed (%s); keeping %s", type(e).__name__, self.enabled)

    def send_one(self, body: dict[str, Any]) -> bool:
        error = ""
        for delay in (0.0, *self.RETRY_DELAYS):
            if delay and self._stop.wait(delay):
                break
            try:
                r = self._client.post(self._path, json=body)
                if r.status_code == 204:
                    self.sent += 1
                    return True
                error = f"HTTP {r.status_code}"
                if r.status_code < 500 and r.status_code not in (408, 429):
                    break
            except httpx.HTTPError as e:
                error = type(e).__name__
        self.failed += 1
        log.warning("Face evidence not sent: %s. The alert itself was sent.", error)
        return False

    def start(self) -> None:
        self._threads = [threading.Thread(target=self._send_loop, name="faces-sender", daemon=True),
                         threading.Thread(target=self._face_loop, name="faces-look", daemon=True),
                         threading.Thread(target=self._poll_loop, name="faces-setting", daemon=True)]
        for t in self._threads:
            t.start()

    def _send_loop(self) -> None:
        while (item := self._queue.get()) is not None:
            self.send_one(item)

    def _poll_loop(self) -> None:
        self.refresh()
        while not self._stop.wait(self._poll):
            self.refresh()

    def status(self) -> dict[str, Any]:
        return {"on": self.enabled, "sent": self.sent, "failed": self.failed, "dropped": self.dropped}

    def close(self, timeout: float = 10.0) -> None:
        self._stop.set()
        for q in (self._frames, self._queue):
            try:
                q.put_nowait(None)
            except queue.Full:
                pass
        deadline = time.monotonic() + timeout
        for t in self._threads:
            t.join(max(0.0, deadline - time.monotonic()))
        self._client.close()
