"""Proof drill (docs/proof-drill.md): would this camera, right now, notice a person in the restricted zone?

A test person is drawn into copies of the newest real picture, inside a saved zone. The same detector and the same
zone rule as for real alerts then look at the copies. Nothing here touches the live tracks, rule or incidents, and
real detection goes on meanwhile.
"""

import logging
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import cv2
import httpx
import numpy as np

from .detection import TrackedPerson
from .rules import RestrictedZoneRule
from .zones import Zone

log = logging.getLogger("nigah_worker.drill")

PICTURES = 6
PERSON_HEIGHT = 0.35  # of the picture's height, reduced until it fits; a bigger person would be an easier test
MATCH_IOU = 0.4  # the detector's box must be this close to where the person was drawn
PERSON = Path(__file__).with_name("test_person.png")


def place(zone: Zone, width: int, height: int, aspect: float, anchor: str) -> tuple[int, int, int, int]:
    """Where to draw: the person's anchor goes to the point of the zone that is farthest from its edges."""
    mask = np.zeros((height, width), np.uint8)
    cv2.fillPoly(mask, [np.round(np.array(zone.points) * (width, height)).astype(np.int32)], 255)
    padded = cv2.copyMakeBorder(mask, 1, 1, 1, 1, cv2.BORDER_CONSTANT)  # the picture's edge is an edge too
    _, _, _, (cx, cy) = cv2.minMaxLoc(cv2.distanceTransform(padded, cv2.DIST_L2, 5)[1:-1, 1:-1])
    room = 2 * min(cy, height - cy) if anchor == "center" else cy
    h = int(min(PERSON_HEIGHT * height, max(room, 0.2 * height)))
    w = max(1, int(h * aspect))
    top = cy - h // 2 if anchor == "center" else cy - h
    return cx - w // 2, top, w, h


def paste(image: np.ndarray, person: np.ndarray, x: int, y: int, w: int, h: int) -> tuple[float, float, float, float] | None:
    """Blend the person (BGRA) into `image` in place, in the light of the scene. Returns the visible box."""
    small = cv2.resize(person, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)
    x1, y1, x2, y2 = max(x, 0), max(y, 0), min(x + w, image.shape[1]), min(y + h, image.shape[0])
    if x2 <= x1 or y2 <= y1:
        return None
    part, behind = small[y1 - y:y2 - y, x1 - x:x2 - x], image[y1:y2, x1:x2].astype(np.float32)
    # A person in a dark corner is dark too. Without this, a drill would pass where a real person is invisible.
    light = float(np.clip(behind.mean() / 110.0, 0.05, 1.3))
    alpha = part[:, :, 3:] / 255.0
    image[y1:y2, x1:x2] = np.clip(part[:, :, :3] * light * alpha + behind * (1 - alpha), 0, 255).astype(np.uint8)
    return float(x1), float(y1), float(x2), float(y2)


def _iou(a, b) -> float:
    w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0.0
    return w * h / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - w * h)


def run_drill(picture: np.ndarray, zones: list[Zone], detect: Callable[[np.ndarray], np.ndarray], rule_args: tuple,
              person: np.ndarray | None = None) -> tuple[dict, np.ndarray | None]:
    """(result for the API, the last test picture). `detect` returns rows of x1, y1, x2, y2, score, class."""
    if not zones:
        return {"outcome": "no_zones"}, None
    person = cv2.imread(str(PERSON), cv2.IMREAD_UNCHANGED) if person is None else person
    height, width = picture.shape[:2]
    best, best_picture = None, None
    now = datetime.now(UTC)
    for zone in zones:
        rule = RestrictedZoneRule([zone], *rule_args)  # its own rule: no memory shared with the real one
        x, y, w, h = place(zone, width, height, person.shape[1] / person.shape[0], rule.anchor)
        seen, score, entered = 0, 0.0, False
        for n in range(PICTURES):
            test = picture.copy()
            box = paste(test, person, x + round((n - PICTURES / 2) * w * 0.03), y, w, h)
            found = [] if box is None else [(r, _iou(r[:4], box)) for r in detect(test)]
            hit = max(found, key=lambda f: f[1], default=(None, 0.0))
            people = []
            if hit[1] >= MATCH_IOU:
                seen, score = seen + 1, max(score, float(hit[0][4]))
                people = [TrackedPerson(1, tuple(float(v) for v in hit[0][:4]), float(hit[0][4]))]
            entered |= bool(rule.update(people, now + timedelta(seconds=n / 10), width, height))
        result = {"outcome": "entered" if entered else "not_entered" if seen >= rule.confirm_frames else "not_seen",
                  "pictures": PICTURES, "seen": seen, "score": round(min(score, 1.0), 4), "zone_id": zone.id}
        # One blind zone is a hole in the fence, so the worst zone decides.
        if best is None or (result["outcome"] == "entered", seen) < (best["outcome"] == "entered", best["seen"]):
            best, best_picture = result, test
    return best, best_picture


class DrillRunner:
    """Runs a drill beside the pipeline when the API asks for one, and sends back what came out."""

    def __init__(self, base_url: str, worker_key: str, camera_id: str, detect: Callable[[np.ndarray], np.ndarray],
                 now: Callable[[], tuple[np.ndarray | None, list[Zone]]], rule_args: tuple, evidence=None,
                 transport: httpx.BaseTransport | None = None) -> None:
        self._client = httpx.Client(base_url=base_url.rstrip("/"), timeout=10.0, transport=transport,
                                    headers={"X-Worker-Key": worker_key, "User-Agent": "nigahsense-worker/0.1"})
        self._camera, self._detect, self._now, self._rule_args, self._evidence = camera_id, detect, now, rule_args, evidence
        self._last: str | None = None
        self._thread: threading.Thread | None = None

    def start(self, drill_id: str) -> None:
        """Called with every preview answer while the API waits, so the same drill is asked for more than once."""
        if drill_id == self._last or (self._thread and self._thread.is_alive()):
            return
        self._last = drill_id
        self._thread = threading.Thread(target=self.run, args=(drill_id,), name=f"drill-{self._camera}", daemon=True)
        self._thread.start()

    def run(self, drill_id: str) -> None:
        picture, zones = self._now()
        try:
            result, shown = ({"outcome": "error"}, None) if picture is None else run_drill(picture, list(zones), self._detect, self._rule_args)
        except Exception:  # noqa: BLE001 - a detector that fails is exactly what a drill should report
            log.exception("drill %s: the detector failed", drill_id)
            result, shown = {"outcome": "error"}, None
        if shown is not None and self._evidence is not None:
            cv2.putText(shown, "DRILL - TEST PERSON", (12, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 220, 255), 2, cv2.LINE_AA)
            self._evidence.submit(self._camera, drill_id, shown, datetime.now(UTC))
            result["snapshot"] = True
        for _ in range(3):
            try:
                if self._client.post(f"/v1/worker/drills/{drill_id}", json=result).status_code < 500:
                    return
            except httpx.HTTPError as e:
                log.warning("drill %s: result not sent (%s)", drill_id, type(e).__name__)

    def close(self) -> None:
        if self._thread:
            self._thread.join(timeout=5)
        self._client.close()
