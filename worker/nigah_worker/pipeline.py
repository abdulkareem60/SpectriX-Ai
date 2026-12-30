"""Connects the parts: source -> tracker -> zone rule -> event publisher (+ optional annotation)."""

import json
import logging
import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from .annotate import VideoSink, draw
from .detection import BackgroundWeaponDetector, PersonTracker, TrackedPerson, WeaponDetection, WeaponResult
from .events import build_event, build_weapon_event, new_session_id
from .live import detection_payload, snapshot_ref
from .rules import RestrictedZoneRule, ZoneEntry
from .sources import Frame
from .zones import Zone

log = logging.getLogger("nigah_worker.pipeline")


@dataclass
class RunStats:
    frames_read: int = 0
    frames_processed: int = 0
    max_people: int = 0
    incidents: int = 0  # events that opened an incident; the others joined one that was already open
    events: list[dict[str, Any]] = field(default_factory=list)
    seconds: float = 0.0


class PreviewSink(Protocol):
    """Receives an annotated frame about once per interval (see preview.PreviewUploader). Must not block."""

    def due(self) -> bool: ...

    def submit(self, image: np.ndarray, captured_at: datetime) -> None: ...


class DetectionSink(Protocol):
    """Receives every analysed frame's people (see live.DetectionPublisher). Must not block."""

    def submit(self, payload: dict[str, Any]) -> None: ...


class EvidenceSink(Protocol):
    """Receives the analysed frame behind each alert (see live.EvidenceUploader). Must not block."""

    def submit(self, camera_id: str, event_id: str, image: np.ndarray, captured_at: datetime) -> None: ...


class IdentitySink(Protocol):
    """Collects face evidence of the person behind each entry (see faces.py). Called after the entries were published."""

    def observe(self, image: np.ndarray, people: list[TrackedPerson], now: datetime, width: int, height: int, session: str,
                entries: list[tuple[ZoneEntry, dict[str, Any]]]) -> None: ...


class EventLog:
    """Local JSONL record of every event the worker produced (one line per event)."""

    def __init__(self, path: str | None) -> None:
        self._path = Path(path) if path else None
        if self._path:
            self._path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def write(self, record: dict[str, Any]) -> None:
        if not self._path:
            return
        with self._lock, self._path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record) + "\n")



@dataclass
class _WeaponOccurrence:
    occurrence_id: str
    weapon_class: str
    box: tuple[float, float, float, float]
    missed: int = 0
    hits: int = 1
    alerted: bool = False


class _WeaponOccurrences:
    """Associate nearby same-class detections without using person tracking.

    An occurrence raises its one event when it has been seen in `min_hits` checks (1: at once, on the first sighting).
    It ends after `max_missed` checks in a row without it; seen again after that, it is a new occurrence."""

    def __init__(self, iou_threshold: float = 0.30, max_missed: int = 2, min_hits: int = 1) -> None:
        if min_hits < 1:
            raise ValueError("min_hits must be at least 1")
        self.iou_threshold = iou_threshold
        self.max_missed = max_missed
        self.min_hits = min_hits
        self._active: list[_WeaponOccurrence] = []
        self._next_id = 0

    @staticmethod
    def _iou(a: tuple[float, float, float, float],
             b: tuple[float, float, float, float]) -> float:
        x1, y1 = max(a[0], b[0]), max(a[1], b[1])
        x2, y2 = min(a[2], b[2]), min(a[3], b[3])
        intersection = max(0.0, x2 - x1) * max(0.0, y2 - y1)
        area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
        area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
        union = area_a + area_b - intersection
        return intersection / union if union > 0 else 0.0

    def reset(self) -> None:
        # Keep the counter: reconnects must not reuse an idempotency key.
        self._active.clear()

    def update(
        self, detections: list[WeaponDetection]
    ) -> list[tuple[WeaponDetection, str]]:
        unmatched = set(range(len(self._active)))
        new_occurrences: list[tuple[WeaponDetection, str]] = []

        for detection in detections:
            best_index = None
            best_iou = self.iou_threshold

            for index in unmatched:
                active = self._active[index]
                if active.weapon_class != detection.weapon_class:
                    continue
                overlap = self._iou(active.box, detection.box)
                if overlap >= best_iou:
                    best_index, best_iou = index, overlap

            if best_index is not None:
                active = self._active[best_index]
                active.box = detection.box
                active.missed = 0
                active.hits += 1
                unmatched.remove(best_index)
            else:
                self._next_id += 1
                active = _WeaponOccurrence(
                    f"occurrence-{self._next_id}", detection.weapon_class, detection.box
                )
                self._active.append(active)
            if not active.alerted and active.hits >= self.min_hits:
                active.alerted = True
                new_occurrences.append((detection, active.occurrence_id))

        for index in unmatched:
            self._active[index].missed += 1

        self._active = [
            item for item in self._active if item.missed <= self.max_missed
        ]
        return new_occurrences

def run_pipeline(
    frames: Iterable[Frame],
    tracker: PersonTracker,
    rule: RestrictedZoneRule,
    publish: Callable[[dict[str, Any]], None],
    camera_id: str,
    session_id: str,
    stop: threading.Event,
    frame_stride: int = 1,
    event_log: EventLog | None = None,
    annotated_path: str | None = None,
    show_window: bool = False,
    fps_hint: Callable[[], float] = lambda: 10.0,
    max_frames: int | None = None,
    zone_update: Callable[[], list[Zone] | None] | None = None,
    frame_check: Callable[[int, int], None] | None = None,
    preview: PreviewSink | None = None,
    detections: DetectionSink | None = None,
    evidence: EvidenceSink | None = None,
    identity: IdentitySink | None = None,
    weapon_detector=None,
    weapon_frame_interval: int = 3,
    weapon_min_hits: int = 1,
    weapon_max_missed: int = 2,
) -> RunStats:
    """`weapon_detector`: None (off); a detector with update(image), run here on every `weapon_frame_interval`-th
    analysed frame; or a BackgroundWeaponDetector, which checks frames on its own thread so a slow weapon model never
    delays person tracking or zone alerts. Its results are turned into events here, on the frame they were found in."""
    if weapon_frame_interval < 1:
        raise ValueError("weapon_frame_interval must be at least 1")
    stats = RunStats()
    weapon_occurrences = _WeaponOccurrences(max_missed=weapon_max_missed, min_hits=weapon_min_hits)
    current_weapons: list[WeaponDetection] = []
    background = isinstance(weapon_detector, BackgroundWeaponDetector)

    def weapon_alerts(image, captured_at, frame_index: int, found: list[WeaponDetection], people_now) -> None:
        """Turn one finished weapon check into events (one per newly confirmed occurrence), with a snapshot of the
        frame that was checked."""
        occurrences = weapon_occurrences.update(found)
        weapon_snapshot = (
            draw(
                image, rule.zones, people_now, rule,
                "possible weapon", stats.incidents,
                weapons=found,
            )
            if occurrences and evidence is not None
            else None
        )
        for detection, occurrence_id in occurrences:
            event = build_weapon_event(
                detection.weapon_class,
                detection.score,
                captured_at,
                camera_id,
                session_id,
                occurrence_id,
            )
            if evidence is not None:
                event["evidence"] = snapshot_ref(
                    camera_id, event["event_id"], captured_at
                )
            stats.events.append(event)
            log.warning(
                "POSSIBLE WEAPON class=%s score=%.2f frame=%d -> sending %s",
                detection.weapon_class, detection.score,
                frame_index, event["event_id"],
            )
            if event_log:
                event_log.write({
                    "type": "event_emitted",
                    "frame": frame_index,
                    "event": event,
                })
            publish(event)
            if evidence is not None and weapon_snapshot is not None:
                evidence.submit(
                    camera_id, event["event_id"],
                    weapon_snapshot, captured_at,
                )
    sink: VideoSink | None = None
    t0 = time.monotonic()
    last_log = t0
    try:
        for frame in frames:
            if stop.is_set():
                break
            stats.frames_read += 1
            if frame.restarted:
                tracker.reset()
                rule.reset()
                session_id = new_session_id()  # track numbers start again: without this a new person could be merged into an old incident
                weapon_occurrences.reset()
                current_weapons = []
                if background:
                    weapon_detector.clear()
            if frame.index % frame_stride:
                continue
            h, w = frame.image.shape[:2]
            if zone_update is not None:  # zones saved through the API apply between two frames, no restart
                new_zones = zone_update()
                if new_zones is not None:
                    rule.set_zones(new_zones)
            if frame_check is not None:
                frame_check(w, h)
            people = tracker.update(frame.image)
            stats.frames_processed += 1
            stats.max_people = max(stats.max_people, len(people))
            # Alerts come only from this frame's real detections (never from boxes the dashboard predicts).
            entries = rule.update(people, frame.captured_at, w, h)
            stats.incidents += sum(not e.joined for e in entries)
            snapshot = draw(frame.image, rule.zones, people, rule, "alert", stats.incidents) if entries and evidence else None
            published: list[tuple[ZoneEntry, dict[str, Any]]] = []
            for entry in entries:
                event = build_event(entry, camera_id, session_id)
                if evidence is not None:
                    event["evidence"] = snapshot_ref(camera_id, event["event_id"], frame.captured_at)
                stats.events.append(event)
                log.info("ENTRY zone=%s track=%s score=%.2f frame=%d %s -> sending %s", entry.zone_id, entry.track_id, entry.score,
                         frame.index, "joins the open incident" if entry.joined else "opens an incident", event["event_id"])
                if event_log:
                    event_log.write({"type": "event_emitted", "frame": frame.index, "event": event})
                publish(event)  # first, so the snapshot upload never delays the alert
                if evidence and snapshot is not None:
                    evidence.submit(camera_id, event["event_id"], snapshot, frame.captured_at)
                published.append((entry, event))
            if detections is not None:
                inside = {p.track_id for p in people if any(rule.is_inside(p.track_id, z.id) for z in rule.zones)}
                detections.submit(detection_payload(frame.index, frame.captured_at, datetime.now(UTC), w, h, people, inside, rule.zones))

            if identity is not None:  # after the alerts and boxes; a failure here only means "no identity note"
                try:
                    identity.observe(frame.image, people, frame.captured_at, w, h, session_id, published)
                except Exception:
                    log.exception("Face evidence failed on this frame; alerts are not affected")

            if weapon_detector is not None:
                due = (stats.frames_processed - 1) % weapon_frame_interval == 0
                if background:
                    # Checks finished since the last frame; people boxes are left out of the snapshot because they
                    # belong to a newer frame than the one the weapon was found in.
                    result: WeaponResult
                    for result in weapon_detector.results():
                        current_weapons = result.detections
                        weapon_alerts(result.image, result.captured_at, frame.index, result.detections, [])
                    if due:
                        weapon_detector.offer(frame.image, frame.captured_at)
                elif due:
                    current_weapons = weapon_detector.update(frame.image)
                    weapon_alerts(frame.image, frame.captured_at, frame.index, current_weapons, people)

            # Events are handed to the publisher before preview work.
            preview_due = preview is not None and preview.due()
            if annotated_path or show_window or preview_due:
                img = draw(
                    frame.image, rule.zones, people, rule,
                    f"frame {frame.index}", stats.incidents,
                    weapons=current_weapons,
                )
                if preview_due:
                    preview.submit(img, frame.captured_at)
                if annotated_path:
                    if sink is None:
                        sink = VideoSink(annotated_path, fps_hint() / frame_stride, (w, h))
                        log.info("Writing annotated video (%s) to %s; it becomes playable when the worker stops normally",
                                 sink.codec, annotated_path)
                    sink.write(img)
                if show_window:
                    import cv2

                    cv2.imshow("SpectriX Ai worker (press q to stop)", img)
                    if cv2.waitKey(1) & 0xFF == ord("q"):
                        stop.set()

            now = time.monotonic()
            if now - last_log >= 10:
                log.info("Processed %d frames (%.1f fps), %d people now, %d events so far",
                         stats.frames_processed, stats.frames_processed / (now - t0), len(people), len(stats.events))
                last_log = now
            if max_frames and stats.frames_read >= max_frames:
                break
    finally:
        stats.seconds = time.monotonic() - t0
        if sink:
            final = sink.close()
            if final:
                log.info("Annotated video saved: %s (%d frames, %s)", final, sink.frames, sink.codec)
        if show_window:
            import cv2

            cv2.destroyAllWindows()
    return stats
