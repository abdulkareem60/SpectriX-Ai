"""One cloud worker for every dashboard camera in the staging LiveKit room.

Reused unchanged from worker/nigah_worker: run_pipeline (tracking -> zone rule -> event), ByteTrack settings,
RestrictedZoneRule, build_event, zone sync from the API, and the event, snapshot and preview uploaders. New here:
frames come from LiveKit, and one GPU model is shared by all cameras, so the number of viewers never changes the
amount of detection work. A device publishes as a dashboard camera (identity `<camera_id>.<who>-<device>`, see
session.py); zones and incidents belong to that camera ID.
"""

import asyncio
import json
import logging
import os
import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import cv2
import numpy as np
from livekit import rtc

from nigah_worker.detection import BackgroundWeaponDetector, OnnxWeaponDetector
from nigah_worker.faces import FaceEvidenceService
from nigah_worker.events import new_session_id
from nigah_worker.live import EvidenceUploader
from nigah_worker.preview import PreviewUploader
from nigah_worker.publisher import EventApiClient, EventPublisher
from nigah_worker.zone_sync import ZoneApiClient, ZoneSync, ZoneSyncError
from nigah_worker.pipeline import run_pipeline
from nigah_worker.remote_detection import _bytetrack
from nigah_worker.rules import RestrictedZoneRule
from nigah_worker.sources import Frame
from nigah_worker.zones import Zone
from session import camera_of

# Registered People face models (YuNet + SFace), shipped by live/app.py when SPECTRIX_FACE_MODEL_DIR is set at deploy.
FACE_MODEL_DIR = os.environ.get("FACE_MODEL_DIR", "/models/faces")


@dataclass(frozen=True)
class WeaponSettings:
    """Possible-weapon alerts (staging feature flag). On only when WEAPON_DETECTION=on and the model file is there:
    live/app.py sets both when SPECTRIX_WEAPON_MODEL is given at deploy. A possible weapon is an alert for an operator
    to check, never a finding and never an automatic action."""
    enabled: bool
    model: str
    confidence: float
    min_hits: int
    max_missed: int
    frame_interval: int
    tiles: bool = False  # also check overlapping parts of the picture, for small weapons (about 4x the work)

    @classmethod
    def from_env(cls) -> "WeaponSettings":
        model = os.environ.get("WEAPON_MODEL", "/models/weapon.onnx")
        on = os.environ.get("WEAPON_DETECTION", "off") == "on" and os.path.isfile(model)
        return cls(on, model, float(os.environ.get("WEAPON_CONFIDENCE", "0.6")), int(os.environ.get("WEAPON_MIN_HITS", "2")),
                   int(os.environ.get("WEAPON_MAX_MISSED", "10")), int(os.environ.get("WEAPON_FRAME_INTERVAL", "3")),
                   os.environ.get("WEAPON_TILES", "off") == "on")


WEAPONS = WeaponSettings.from_env()
# A weapon already alerted stays the same incident while its score is at most this far below the alert confidence.
WEAK_MARGIN = 0.15

log = logging.getLogger("spectrix_live")


@dataclass(frozen=True)
class ApiLink:
    """Where alerts, snapshots, previews and zones go: the staging API, with the worker key."""
    url: str
    key: str
    zone_poll_seconds: float = 60.0  # each check reads Firestore; keep it high on the free plan
    work_dir: str = "/tmp/spectrix-live"


# A phone may send its pictures lying on their side with a note how far to turn them (WebRTC rotation: 1, 2, 3 = 90, 180,
# 270 degrees clockwise). Browsers turn them before showing them; LiveKit's Python stream only passes the note on.
TURN = {1: cv2.ROTATE_90_CLOCKWISE, 2: cv2.ROTATE_180, 3: cv2.ROTATE_90_COUNTERCLOCKWISE}


def upright(img: np.ndarray, rotation: int) -> np.ndarray:
    return cv2.rotate(img, TURN[rotation]) if rotation in TURN else img


def to_bgr(fr: rtc.VideoFrame) -> np.ndarray:
    if fr.width % 2 or fr.height % 2:  # a small simulcast copy can have an odd size, which OpenCV's I420 reader rejects
        rgb = fr.convert(rtc.VideoBufferType.RGB24)
        return cv2.cvtColor(np.frombuffer(rgb.data, np.uint8).reshape(fr.height, fr.width, 3), cv2.COLOR_RGB2BGR)
    return cv2.cvtColor(np.frombuffer(fr.data, np.uint8).reshape(fr.height * 3 // 2, fr.width), cv2.COLOR_YUV2BGR_I420)


class SharedDetector:
    """One YOLO model. Frames that arrive together from different cameras are detected in one batch."""

    def __init__(self, weights: str, device: int | str = 0, conf: float = 0.35, iou: float = 0.5, imgsz: int = 640, max_batch: int = 4):
        from ultralytics import YOLO

        self.model, self.args, self.max_batch = YOLO(weights), dict(classes=[0], conf=conf, iou=iou, imgsz=imgsz, device=device, verbose=False), max_batch
        self.cond, self.waiting, self.closed = threading.Condition(), deque(), False
        self.infer_ms, self.batches = deque(maxlen=50_000), deque(maxlen=50_000)
        for n in (1, 2, 4, 1):
            self.model.predict([np.zeros((720, 1280, 3), np.uint8)] * n, **self.args)
        threading.Thread(target=self._run, name="gpu", daemon=True).start()

    def detect(self, img: np.ndarray) -> np.ndarray:
        job = [img, threading.Event(), None]
        with self.cond:
            self.waiting.append(job)
            self.cond.notify()
        if not job[1].wait(10):
            raise TimeoutError("GPU did not answer within 10 s")
        if isinstance(job[2], Exception):
            raise job[2]
        return job[2]

    def _run(self) -> None:
        while True:
            with self.cond:
                self.cond.wait_for(lambda: self.waiting or self.closed)
                if self.closed:
                    return
                jobs = [self.waiting.popleft() for _ in range(min(len(self.waiting), self.max_batch))]
            t = time.perf_counter()
            try:
                res = [r.boxes.data.cpu().numpy().astype(np.float32) for r in self.model.predict([j[0] for j in jobs], **self.args)]
            except Exception as e:  # noqa: BLE001 - handed to the cameras that were waiting
                res = [e] * len(jobs)
            self.infer_ms.append((time.perf_counter() - t) * 1000)
            self.batches.append(len(jobs))
            for j, r in zip(jobs, res):
                j[2] = r
                j[1].set()

    def close(self) -> None:
        with self.cond:
            self.closed = True
            self.cond.notify()


class CameraTracker:
    """nigah_worker PersonTracker: shared GPU detection, its own ByteTrack."""

    def __init__(self, detector: SharedDetector, tracker_yaml: str) -> None:
        self.detector, self.tracker = detector, _bytetrack(tracker_yaml)

    def update(self, frame: np.ndarray):
        return self.tracker(self.detector.detect(frame), frame)

    def reset(self) -> None:
        self.tracker.reset()


class RecordingRule(RestrictedZoneRule):
    """The real rule, unchanged. It also reports every confirmed entry and whether it alerted or joined an open incident."""

    def __init__(self, zones: list[Zone], args: tuple, on_entry) -> None:
        super().__init__(zones, *args)
        self.on_entry = on_entry

    def update(self, people, now, width, height):
        entries = super().update(people, now, width, height)
        for e in entries:
            self.on_entry(e, not e.joined)
        return entries


class Camera:
    """One published camera. Always analyses the newest frame, so a delay can never build up."""

    def __init__(self, worker: "RoomWorker", camera_id: str, zones: list[Zone] | None = None) -> None:
        self.worker, self.id = worker, camera_id
        zones = list(zones or [])
        self.cond, self.newest = threading.Condition(), None
        self.stop = threading.Event()
        self.rule = RecordingRule(zones, worker.rule_args, self._entry)
        self.tracker = CameraTracker(worker.detector, worker.tracker_yaml)
        self.received = self.analysed = self.unlabelled = self.failures = 0
        self.last_received = self.last_analysed = time.time()
        self.size = (0, 0)  # of the analysed picture, after turning it upright
        self.rotation = 0  # degrees the device asked for
        self.noted = (time.time(), 0, 0)  # last summary in the log: when, pictures received and analysed until then
        self.times = deque(maxlen=50_000)  # (device time, received, analysed), all epoch seconds
        self.error: str | None = None
        self.current = None
        self.new_zones = None
        self.record = None  # tests put a list here
        self.opened: set[str] = set()  # idempotency keys that already alerted
        self.device = ""  # LiveKit identity of the device sending pictures now
        self.zones_loaded = worker.api is None
        self.sync: ZoneSync | None = None
        self.preview: PreviewUploader | None = None
        self.faces: FaceEvidenceService | None = None
        self.weapons: BackgroundWeaponDetector | None = None
        if worker.weapons.enabled:  # its own thread and CPU model per camera: person tracking never waits for it
            self.weapons = BackgroundWeaponDetector(OnnxWeaponDetector(worker.weapons.model, confidence=worker.weapons.confidence,
                                                                       tiles=worker.weapons.tiles,
                                                                       weak_confidence=max(0.0, worker.weapons.confidence - WEAK_MARGIN)),
                                                    name=f"weapons-{camera_id}")
        api = worker.api
        if api:
            self.sync = ZoneSync(ZoneApiClient(api.url, api.key, timeout=70.0), camera_id, Path(api.work_dir) / f"zones-{camera_id}.json",
                                 api.zone_poll_seconds, self.stop)
            self.preview = PreviewUploader(api.url, api.key, camera_id)
            self.preview.start()
            if FACE_MODEL_DIR and os.path.isdir(FACE_MODEL_DIR):  # Registered People; off when the models are not shipped
                self.faces = FaceEvidenceService(api.url, api.key, camera_id, FACE_MODEL_DIR, api.zone_poll_seconds)
                self.faces.start()
        self.thread = threading.Thread(target=self._run, name=f"cam-{camera_id}", daemon=True)
        self.thread.start()

    def put(self, ev: rtc.VideoFrameEvent) -> None:
        now, md = time.time(), ev.metadata
        ts = md.user_timestamp if md is not None and md.HasField("user_timestamp") else 0
        fid = md.frame_id if md is not None and md.HasField("frame_id") else 0
        self.received += 1
        self.unlabelled += not ts
        with self.cond:
            self.newest = (ev.frame, ts, fid, now, int(ev.rotation))
            self.cond.notify()

    def frames(self):
        n, last_at, next_at = 0, time.time(), 0.0
        while not self.stop.is_set():
            pause = next_at - time.monotonic()
            if pause > 0:
                time.sleep(pause)
            with self.cond:
                if not self.cond.wait_for(lambda: self.newest is not None or self.stop.is_set(), timeout=1):
                    continue
                if self.stop.is_set():
                    return
                item, self.newest = self.newest, None
            fr, ts, fid, at, rotation = item
            # step in fixed intervals so the cap does not round down to a slower rate; do not save up unused time
            next_at = max(next_at + 1 / self.worker.max_fps, time.monotonic() - 0.5 / self.worker.max_fps)
            img = upright(to_bgr(fr), rotation)
            size = (img.shape[1], img.shape[0])
            if (size, rotation * 90) != (self.size, self.rotation):
                log.info("camera %s: picture %dx%d, turned by %d degrees", self.id, *size, rotation * 90)
                self.rotation = rotation * 90
            # After a gap longer than the rule remembers, or a new picture size, old tracks mean nothing.
            restarted = n > 0 and (at - last_at > self.rule.track_gap_seconds)
            self.size, last_at, n = size, at, n + 1
            self.current = (ts, fid, at)
            # The worker's clock is used for alerts: a phone's clock can be wrong. The device time only matches boxes to frames.
            yield Frame(img, fid or n, datetime.fromtimestamp(at, UTC), restarted)

    # DetectionSink for run_pipeline
    def submit(self, payload: dict) -> None:
        ts, fid, at = self.current
        done = time.time()
        self.analysed += 1
        self.last_analysed = done
        self.times.append((ts / 1e6, at, done))
        self._note(done, payload["people"])
        self.worker.send("boxes", {"c": self.id, "f": fid, "t": ts, "a": round(done * 1000), "d": round((done - at) * 1000),
                                   "p": [[p["track_id"], *p["box"], p["score"], int(p["in_zone"])] for p in payload["people"]]}, reliable=False)
        if self.record is not None:
            self.record.append((fid, ts, at, done, payload))

    def _note(self, now: float, people: list[dict]) -> None:
        """Every 5 seconds: what this camera sends and what was seen in the latest picture, to compare cameras afterwards."""
        since, received, analysed = self.noted
        if now - since < 5:
            return
        self.noted = (now, self.received, self.analysed)
        log.info("camera %s: %dx%d turned %d, received %.1f and analysed %.1f pictures/s, people %s", self.id, *self.size, self.rotation,
                 (self.received - received) / (now - since), (self.analysed - analysed) / (now - since),
                 [{"track": p["track_id"], "score": round(p["score"], 2), "box": [round(v, 3) for v in p["box"]], "zone": bool(p["in_zone"])} for p in people])

    def _publish(self, event: dict) -> None:
        ts, fid, at = self.current
        if self.worker.publisher:  # the incident history: the API stores it and pushes it to every dashboard
            self.worker.publisher.publish(event)
        joined = event["idempotency_key"] in self.opened  # the same person again: one more entry, not a new alert
        self.opened.add(event["idempotency_key"])
        if not joined:
            self.worker.alerts.append({"event": event, "frame_id": fid, "received": at, "sent": time.time()})
        if event["event_type"] == "weapon_detected":
            log.warning("camera %s: possible %s (score %.2f), %s", self.id, event["weapon_class"], event["detection_score"], "added to the open incident" if joined else "new incident")
        else:
            log.warning("camera %s: entry in zone %s, track %s, %s", self.id, event["zone_id"], event["track_id"], "added to the open incident" if joined else "new incident")
        self.worker.send("alert", {"event": event, "joined": joined, "f": fid, "t": ts, "seen": round(at * 1000), "sent": round(time.time() * 1000)}, reliable=True)

    def _entry(self, e, alerted: bool) -> None:
        self.worker.entries.append({"camera": self.id, "track": e.track_id, "at": e.occurred_at.timestamp(), "score": e.score, "alerted": alerted})

    def _zones(self):
        z, self.new_zones = self.new_zones, None
        if z is None and self.sync is not None:
            z = self.sync.take_update()
        return z

    def _load_zones(self) -> None:
        """The zones saved in the dashboard for this camera, loaded beside the pipeline so boxes never wait for the API
        (a Render Free cold start takes about a minute). Until they arrive nothing can alert; the status says so."""
        self.zones_loaded = self.sync is None
        while self.sync is not None and not self.stop.is_set():
            try:
                self.new_zones = self.sync.initial()  # applied by the pipeline between two frames
                self.zones_loaded, self.error = True, None
                self.sync.start()
                return
            except ZoneSyncError as e:
                self.error = f"zones not loaded yet: {e}"
                log.warning("camera %s: %s", self.id, e)
                self.stop.wait(10)

    def _run(self) -> None:
        threading.Thread(target=self._load_zones, name=f"zones-{self.id}", daemon=True).start()
        while not self.stop.is_set():  # an error must never leave a camera unmonitored
            try:
                run_pipeline(self.frames(), self.tracker, self.rule, self._publish, self.id, new_session_id(), self.stop,
                             zone_update=self._zones, detections=self, preview=self.preview, evidence=self.worker.evidence, identity=self.faces,
                             frame_check=self.sync.check_frame if self.sync else None,
                             weapon_detector=self.weapons, weapon_frame_interval=self.worker.weapons.frame_interval,
                             weapon_min_hits=self.worker.weapons.min_hits, weapon_max_missed=self.worker.weapons.max_missed)
            except Exception as e:  # noqa: BLE001 - shown in the status and retried
                self.error, self.failures = f"{type(e).__name__}: {e}", self.failures + 1
                log.exception("camera %s failed; restarting its detection", self.id)
                self.stop.wait(min(5, 0.5 * self.failures))

    def close(self) -> None:
        self.stop.set()
        with self.cond:
            self.cond.notify()
        self.thread.join(timeout=5)
        for part in (self.faces, self.weapons, self.preview, self.sync):
            if part is not None:
                try:
                    part.close()
                except Exception:  # noqa: BLE001 - closing must not stop the others
                    log.exception("camera %s: closing %s failed", self.id, type(part).__name__)


class RoomWorker:
    def __init__(self, detector: SharedDetector, tracker_yaml: str, rule_args: tuple, zones_for, max_fps: float = 30.0,
                 allowed: frozenset[str] | None = None, api: ApiLink | None = None, weapons: WeaponSettings | None = None) -> None:
        """`allowed`: dashboard camera IDs a device may publish as (None: any identity is its own camera, as in the lab).
        `api`: send alerts, snapshots and previews to the staging API and read each camera's zones from it.
        `weapons`: possible-weapon alerts (default: from the environment, off unless the flag and model are there)."""
        self.detector, self.tracker_yaml, self.rule_args, self.zones_for, self.max_fps = detector, tracker_yaml, rule_args, zones_for, max_fps
        self.allowed, self.api = allowed, api
        self.weapons = weapons or WEAPONS
        self.publisher: EventPublisher | None = None
        self.evidence: EvidenceUploader | None = None
        if api:
            Path(api.work_dir).mkdir(parents=True, exist_ok=True)
            self.publisher = EventPublisher(EventApiClient(api.url, api.key, timeout=70.0), Path(api.work_dir) / "outbox.jsonl")
            self.publisher.start()
            self.evidence = EvidenceUploader(api.url, api.key, save_dir=None)
            self.evidence.start()
        self.cameras: dict[str, Camera] = {}
        self.live: dict[str, str] = {}  # camera id -> track sid being read now
        self.alerts: list[dict] = []
        self.entries: list[dict] = []  # every confirmed entry, including those that joined an open incident
        self.room = rtc.Room()
        self.loop: asyncio.AbstractEventLoop | None = None
        self.tasks: set = set()
        self.send_errors = 0
        self.connected = False

    def send(self, topic: str, msg: dict, reliable: bool) -> None:
        async def go():
            try:
                await self.room.local_participant.publish_data(json.dumps(msg, separators=(",", ":")), reliable=reliable, topic=topic)
            except Exception as e:  # noqa: BLE001
                self.send_errors += 1
                if self.send_errors <= 3:
                    log.warning("could not send %s: %s", topic, e)

        asyncio.run_coroutine_threadsafe(go(), self.loop)

    async def connect(self, url: str, token: str) -> None:
        self.loop = asyncio.get_running_loop()

        @self.room.on("track_subscribed")
        def _(track, pub, who):
            if track.kind == rtc.TrackKind.KIND_VIDEO:
                self._spawn(self._read(track, pub.sid, who.identity))

        @self.room.on("track_unsubscribed")
        def _(track, pub, who):
            cid = self.camera_id(who.identity)
            if cid and self.live.get(cid) == pub.sid:
                del self.live[cid]

        @self.room.on("connected")
        def _():
            self.connected = True

        @self.room.on("reconnected")
        def _():
            self.connected = True

        @self.room.on("reconnecting")
        def _():
            self.connected = False

        @self.room.on("disconnected")
        def _(*_a):
            self.connected = False

        await self.room.connect(url, token)
        self.connected = True

    def _spawn(self, coro) -> None:
        t = asyncio.ensure_future(coro)
        self.tasks.add(t)
        t.add_done_callback(self.tasks.discard)

    def camera_id(self, identity: str) -> str | None:
        return identity if self.allowed is None else camera_of(identity, self.allowed)

    async def _read(self, track, sid: str, identity: str) -> None:
        cid = self.camera_id(identity)
        if cid is None:
            log.warning("ignoring video from %s: not a dashboard camera", identity)
            return
        cam = self.cameras.get(cid)
        if cam is None:  # a camera that reconnects keeps its tracks, so it does not alert twice
            cam = self.cameras[cid] = Camera(self, cid, None if self.api else self.zones_for(cid))
        self.live[cid] = sid
        cam.device = identity
        identity = cid
        stream = rtc.VideoStream.from_track(track=track, format=rtc.VideoBufferType.I420, capacity=1)
        try:
            async for ev in stream:
                if self.live.get(identity) != sid:
                    break
                if ev.frame.width < 64:  # LiveKit sends tiny 8x8 placeholder frames when a camera starts or stops
                    continue
                cam.last_received = time.time()
                cam.put(ev)
        finally:
            if self.live.get(identity) == sid:
                del self.live[identity]
            await stream.aclose()

    def status(self) -> dict:
        now = time.time()
        cams = {}  # "live" needs real pictures: a device that vanishes leaves its LiveKit stream open without ending it
        for c in list(self.cameras.values()):
            recent = [t for t in list(c.times)[-200:] if t[2] > now - 5]
            cams[c.id] = {"live": now - c.last_received < 5, "analysed_fps": round(len(recent) / 5, 1), "size": c.size, "rotation": c.rotation, "error": c.error, "failures": c.failures,
                          "seconds_since_analysed": round(now - c.last_analysed, 1), "received": c.received, "analysed": c.analysed,
                          "unlabelled": c.unlabelled, "device": c.device, "faces": c.faces.status() if c.faces else None,
                          "weapons": {"checked": c.weapons.checked, "skipped": c.weapons.skipped, "failures": c.weapons.failures, "last_ms": round(c.weapons.last_seconds * 1000)} if c.weapons else None,
                          "zones_loaded": getattr(c, "zones_loaded", True), "zones": [{"id": z.id, "name": z.name, "points": z.points} for z in c.rule.zones]}
        return {"cameras": cams, "alerts": len(self.alerts), "connected": self.connected, "at": round(now * 1000)}

    async def close(self) -> None:
        for c in self.cameras.values():
            await asyncio.to_thread(c.close)
        await self.room.disconnect()
        for part in (self.evidence, self.publisher):  # the publisher last: unsent alerts are retried until it closes
            if part is not None:
                await asyncio.to_thread(part.close)
