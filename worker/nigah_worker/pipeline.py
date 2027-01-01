"""Connects the parts: source -> tracker -> zone rule -> event publisher (+ optional annotation)."""

import json
import logging
import math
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
    unsure: int = 0  # checks in a row without a clear (not weak) sighting
    hits: int = 1
    alerted: bool = False


Box = tuple[float, float, float, float]


def _overlap(a: Box, b: Box) -> tuple[float, float, float]:
    """(IoU, share of the smaller box that is covered, smaller area / larger area)."""
    w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    inter = max(0.0, w) * max(0.0, h)
    small, large = sorted((max(0.0, x[2] - x[0]) * max(0.0, x[3] - x[1]) for x in (a, b)))
    if small <= 0:
        return 0.0, 0.0, 0.0
    return inter / (small + large - inter), inter / small, small / large


class _WeaponOccurrences:
    """Associate nearby same-class detections without using person tracking.

    An occurrence raises its one event when it has been seen in `min_hits` checks (1: at once, on the first sighting).
    It ends after `max_missed` checks in a row without it; seen again after that, it is a new occurrence.

    One weapon must not become several incidents. Measured on staging footage (2026-12-30), that happened in two ways:
    the model gives two boxes for one gun (the gun, and the gun with the hand), and a hand or camera moves so fast that
    the boxes of two checks hardly overlap. So nested boxes of similar size count as one, and a box may also match an
    occurrence whose centre is near it. Every box matches at most one occurrence and the closest pairs go first, so two
    weapons seen in the same check always stay two occurrences. A box that is only near, without overlap, keeps the
    occurrence but does not count as another sighting: false boxes jump around, and must not confirm each other.

    A third way: the score of a gun that stays in view drops below the alert confidence for a second. A `weak` box
    therefore keeps an occurrence that has alerted going, but only for UNSURE times `max_missed` checks, so that something gun-like
    left behind cannot hide the weapon's return for long. A weak box never opens an occurrence or counts as a hit."""

    UNSURE = 2

    NESTED = 0.7  # share of the smaller box inside the larger one
    SIMILAR = 0.3  # smaller area / larger area; a small weapon inside a much larger box stays its own weapon
    NEAR = 0.6  # centre distance in box diagonals: boxes this near still touch

    def __init__(self, iou_threshold: float = 0.30, max_missed: int = 2, min_hits: int = 1) -> None:
        if min_hits < 1:
            raise ValueError("min_hits must be at least 1")
        self.iou_threshold = iou_threshold
        self.max_missed = max_missed
        self.min_hits = min_hits
        self._active: list[_WeaponOccurrence] = []
        self._next_id = 0

    def reset(self) -> None:
        # Keep the counter: reconnects must not reuse an idempotency key.
        self._active.clear()

    def _one_box_per_weapon(self, detections: list[WeaponDetection]) -> list[WeaponDetection]:
        kept: list[WeaponDetection] = []
        for d in sorted(detections, key=lambda d: d.score, reverse=True):
            if not any(k.weapon_class == d.weapon_class and self._nested(k.box, d.box) for k in kept):
                kept.append(d)
        return kept

    def _nested(self, a: Box, b: Box) -> bool:
        _, covered, similar = _overlap(a, b)
        return covered >= self.NESTED and similar >= self.SIMILAR

    def _match(self, a: Box, b: Box) -> float | None:
        """How well two boxes fit one weapon (higher is better), or None when they do not. Overlap beats nearness."""
        iou, _, similar = _overlap(a, b)
        if iou >= self.iou_threshold or self._nested(a, b):
            return 1.0 + iou
        diagonal = (math.hypot(a[2] - a[0], a[3] - a[1]) + math.hypot(b[2] - b[0], b[3] - b[1])) / 2
        distance = math.hypot(a[0] + a[2] - b[0] - b[2], a[1] + a[3] - b[1] - b[3]) / 2
        if similar >= self.SIMILAR and distance <= self.NEAR * diagonal:
            return 1.0 - distance / diagonal
        return None

    def update(self, detections: list[WeaponDetection]) -> list[tuple[WeaponDetection, str]]:
        detections = self._one_box_per_weapon(detections)
        pairs = sorted(
            ((fit, i, j) for i, item in enumerate(self._active) for j, d in enumerate(detections)
             if item.weapon_class == d.weapon_class and (item.alerted or not d.weak) and (fit := self._match(item.box, d.box)) is not None),
            key=lambda p: (-p[0], p[1], p[2]),
        )
        matched: dict[int, tuple[_WeaponOccurrence, bool]] = {}  # detection -> its occurrence, and do they overlap
        seen: set[int] = set()
        for fit, i, j in pairs:
            if i in seen or j in matched:
                continue
            seen.add(i)
            matched[j] = self._active[i], fit >= 1.0
        for i, item in enumerate(self._active):
            if i not in seen:
                item.missed += 1
                item.unsure += 1

        alerts: list[tuple[WeaponDetection, str]] = []
        for j, d in enumerate(detections):
            item, overlaps = matched.get(j, (None, False))
            if d.weak:
                if item is not None:
                    item.box, item.missed = d.box, 0
                    item.unsure += 1
                continue
            if item is None:
                self._next_id += 1
                item = _WeaponOccurrence(f"occurrence-{self._next_id}", d.weapon_class, d.box)
                self._active.append(item)
            else:
                item.box, item.missed, item.unsure = d.box, 0, 0
                item.hits += overlaps
            if not item.alerted and item.hits >= self.min_hits:
                item.alerted = True
                alerts.append((d, item.occurrence_id))
        self._active = [item for item in self._active
                        if item.missed <= self.max_missed and item.unsure <= self.UNSURE * self.max_missed]
        return alerts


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
        found = [d for d in found if not d.weak]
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
                        current_weapons = [d for d in result.detections if not d.weak]
                        weapon_alerts(result.image, result.captured_at, frame.index, result.detections, [])
                    if due:
                        weapon_detector.offer(frame.image, frame.captured_at)
                elif due:
                    checked = weapon_detector.update(frame.image)
                    current_weapons = [d for d in checked if not d.weak]
                    weapon_alerts(frame.image, frame.captured_at, frame.index, checked, people)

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
