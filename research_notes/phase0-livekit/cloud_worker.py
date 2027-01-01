"""Phase 0: one cloud worker for every camera in a LiveKit room.

Reused unchanged from worker/nigah_worker: run_pipeline (tracking -> zone rule -> event), ByteTrack settings,
RestrictedZoneRule, build_event and detection_payload. New here: frames come from LiveKit, and one GPU model is
shared by all cameras, so the number of viewers never changes the amount of detection work.
"""

import asyncio
import json
import logging
import threading
import time
from collections import deque
from datetime import UTC, datetime

import cv2
import numpy as np
from livekit import rtc

from nigah_worker.events import new_session_id
from nigah_worker.pipeline import run_pipeline
from nigah_worker.remote_detection import _bytetrack
from nigah_worker.rules import RestrictedZoneRule
from nigah_worker.sources import Frame
from nigah_worker.zones import Zone

log = logging.getLogger("phase0")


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
    """The real rule, unchanged, plus a copy without the re-entry cooldown. The copy never alerts: it only records
    entries the cooldown held back, so a test can tell "not detected" from "detected, but too soon after the last alert"."""

    def __init__(self, zones: list[Zone], args: tuple, on_entry) -> None:
        super().__init__(zones, *args)
        self.shadow = RestrictedZoneRule(zones, *args[:4], 0.0, *args[5:])
        self.on_entry = on_entry

    def update(self, people, now, width, height):
        events = super().update(people, now, width, height)
        alerted = {(e.zone_id, e.track_id) for e in events}
        for e in self.shadow.update(people, now, width, height):
            self.on_entry(e, (e.zone_id, e.track_id) in alerted)
        return events

    def reset(self) -> None:
        super().reset()
        self.shadow.reset()

    def set_zones(self, zones: list[Zone]) -> None:
        super().set_zones(zones)
        self.shadow.set_zones(zones)


class Camera:
    """One published camera. Always analyses the newest frame, so a delay can never build up."""

    def __init__(self, worker: "RoomWorker", camera_id: str, zones: list[Zone]) -> None:
        self.worker, self.id = worker, camera_id
        self.cond, self.newest = threading.Condition(), None
        self.stop = threading.Event()
        self.rule = RecordingRule(zones, worker.rule_args, self._entry)
        self.tracker = CameraTracker(worker.detector, worker.tracker_yaml)
        self.received = self.analysed = self.unlabelled = self.failures = 0
        self.last_received = self.last_analysed = time.time()
        self.size = (0, 0)
        self.times = deque(maxlen=50_000)  # (device time, received, analysed), all epoch seconds
        self.error: str | None = None
        self.current = None
        self.new_zones = None
        self.record = None  # tests put a list here
        self.thread = threading.Thread(target=self._run, name=f"cam-{camera_id}", daemon=True)
        self.thread.start()

    def put(self, ev: rtc.VideoFrameEvent) -> None:
        now, md = time.time(), ev.metadata
        ts = md.user_timestamp if md is not None and md.HasField("user_timestamp") else 0
        fid = md.frame_id if md is not None and md.HasField("frame_id") else 0
        self.received += 1
        self.unlabelled += not ts
        with self.cond:
            self.newest = (ev.frame, ts, fid, now)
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
            fr, ts, fid, at = item
            # step in fixed intervals so the cap does not round down to a slower rate; do not save up unused time
            next_at = max(next_at + 1 / self.worker.max_fps, time.monotonic() - 0.5 / self.worker.max_fps)
            img = to_bgr(fr)
            size = (fr.width, fr.height)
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
        self.worker.send("boxes", {"c": self.id, "f": fid, "t": ts, "a": round(done * 1000), "d": round((done - at) * 1000),
                                   "p": [[p["track_id"], *p["box"], p["score"], int(p["in_zone"])] for p in payload["people"]]}, reliable=False)
        if self.record is not None:
            self.record.append((fid, ts, at, done, payload))

    def _publish(self, event: dict) -> None:
        ts, fid, at = self.current
        self.worker.alerts.append({"event": event, "frame_id": fid, "received": at, "sent": time.time()})
        self.worker.send("alert", {"event": event, "f": fid, "t": ts, "seen": round(at * 1000), "sent": round(time.time() * 1000)}, reliable=True)

    def _entry(self, e, alerted: bool) -> None:
        self.worker.entries.append({"camera": self.id, "track": e.track_id, "at": e.occurred_at.timestamp(), "score": e.score, "alerted": alerted})
        if not alerted:
            self.worker.send("held", {"c": self.id, "track": e.track_id}, reliable=True)

    def _zones(self):
        z, self.new_zones = self.new_zones, None
        return z

    def _run(self) -> None:
        while not self.stop.is_set():  # an error must never leave a camera unmonitored
            try:
                run_pipeline(self.frames(), self.tracker, self.rule, self._publish, self.id, self.worker.session_id, self.stop,
                             zone_update=self._zones, detections=self)
            except Exception as e:  # noqa: BLE001 - shown in the status and retried
                self.error, self.failures = f"{type(e).__name__}: {e}", self.failures + 1
                log.exception("camera %s failed; restarting its detection", self.id)
                self.stop.wait(min(5, 0.5 * self.failures))

    def close(self) -> None:
        self.stop.set()
        with self.cond:
            self.cond.notify()


class RoomWorker:
    def __init__(self, detector: SharedDetector, tracker_yaml: str, rule_args: tuple, zones_for, max_fps: float = 30.0) -> None:
        self.detector, self.tracker_yaml, self.rule_args, self.zones_for, self.max_fps = detector, tracker_yaml, rule_args, zones_for, max_fps
        self.session_id = new_session_id()
        self.cameras: dict[str, Camera] = {}
        self.live: dict[str, str] = {}  # camera id -> track sid being read now
        self.alerts: list[dict] = []
        self.entries: list[dict] = []  # every confirmed entry, including those the cooldown held back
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
            if self.live.get(who.identity) == pub.sid:
                del self.live[who.identity]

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

    async def _read(self, track, sid: str, identity: str) -> None:
        cam = self.cameras.get(identity)
        if cam is None:  # a camera that reconnects keeps its tracks, so it does not alert twice
            cam = self.cameras[identity] = Camera(self, identity, self.zones_for(identity))
        self.live[identity] = sid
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
            cams[c.id] = {"live": now - c.last_received < 5, "analysed_fps": round(len(recent) / 5, 1), "size": c.size, "error": c.error, "failures": c.failures,
                          "seconds_since_analysed": round(now - c.last_analysed, 1), "received": c.received, "analysed": c.analysed,
                          "unlabelled": c.unlabelled, "zones": [{"id": z.id, "name": z.name, "points": z.points} for z in c.rule.zones]}
        return {"cameras": cams, "alerts": len(self.alerts), "connected": self.connected, "at": round(now * 1000)}

    async def close(self) -> None:
        for c in self.cameras.values():
            c.close()
        await self.room.disconnect()
