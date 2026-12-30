"""Detector/tracker boundary.

Everything model-specific lives behind `PersonTracker`. The rest of the worker (video source, zone
rule, API publisher) only sees `TrackedPerson` objects, so the model, thresholds and tracker can be
changed here without touching anything else.

Contract for any implementation:
  * `update(frame)` is called once per processed frame, in order, from a single thread.
  * It returns the people visible in that frame. Each has a `track_id` (int >= 0) that stays the
    same for the same person across frames as far as the tracker can manage.
  * `box` is in pixels of the given frame: (x1, y1, x2, y2), top-left origin.
  * `score` is the detector's confidence for that box, 0..1.
  * `reset()` forgets all tracks (called when a video restarts or a camera reconnects).
"""

from dataclasses import dataclass
from typing import Protocol

import numpy as np


@dataclass(frozen=True)
class TrackedPerson:
    track_id: int
    box: tuple[float, float, float, float]
    score: float


class PersonTracker(Protocol):
    def update(self, frame: np.ndarray) -> list[TrackedPerson]: ...

    def reset(self) -> None: ...


PERSON_CLASS_ID = 0  # COCO "person" in Ultralytics YOLO models


class YoloPersonTracker:
    """Baseline: Ultralytics YOLO person detection + built-in ByteTrack/BoT-SORT tracking."""

    def __init__(self, model: str, device: str = "cpu", confidence: float = 0.35, iou: float = 0.5,
                 image_size: int = 640, tracker: str = "bytetrack.yaml") -> None:
        from ultralytics import YOLO  # imported here so tests and tools do not need PyTorch

        self._model_path = model
        self._model = YOLO(model)
        self._device = None if device == "auto" else device
        self._conf = confidence
        self._iou = iou
        self._imgsz = image_size
        self._tracker = tracker

    def update(self, frame: np.ndarray) -> list[TrackedPerson]:
        results = self._model.track(
            frame, persist=True, tracker=self._tracker, classes=[PERSON_CLASS_ID], conf=self._conf,
            iou=self._iou, imgsz=self._imgsz, device=self._device, verbose=False,
        )
        boxes = results[0].boxes
        if boxes is None or boxes.id is None:
            return []  # no detections, or the tracker has not confirmed any track yet
        ids = boxes.id.int().tolist()
        xyxy = boxes.xyxy.tolist()
        conf = boxes.conf.tolist()
        return [TrackedPerson(track_id=i, box=(b[0], b[1], b[2], b[3]), score=float(s)) for i, b, s in zip(ids, xyxy, conf, strict=True)]

    def reset(self) -> None:
        predictor = getattr(self._model, "predictor", None)
        for t in getattr(predictor, "trackers", None) or []:
            t.reset()

    def describe(self) -> str:
        return f"{self._model_path} on {self._device or 'auto'} (conf {self._conf}, tracker {self._tracker})"


@dataclass(frozen=True)
class WeaponDetection:
    weapon_class: str
    box: tuple[float, float, float, float]
    score: float
    # Below the alert confidence: never an alert or a sighting, only a sign that a weapon already seen is still there.
    weak: bool = False


class OnnxWeaponDetector:
    """Independent CPU ONNX detector for gun and knife classes.

    The model sees 640x640 pixels, so in a wide camera picture a pistol is only a few pixels. With `tiles`, a check also
    looks at overlapping squares of the picture's full height (or width, if it is upright), one after the other: more
    small weapons are found, but each check takes about four times as long and more ordinary things score high, so it
    needs a higher `confidence` (measured in worker/README.md, possible weapons).

    `second_look`: the whole picture only proposes. Its best boxes, also unsure ones, are enlarged at three sizes and
    checked again, and the score becomes the mean of the three. A pistol gets clearer when enlarged; a post or a
    machine that looked like a weapon at one size usually does not at the others. Costs three model runs per proposal.

    `weak_confidence`: also return boxes from this score up to `confidence`, marked `weak`."""

    CLASS_NAMES = {0: "gun", 3: "knife"}
    # Second look, measured in worker/eval/weapons/README.md. Change only together with a new measurement there.
    PROPOSE = 0.20  # lowest score of the whole picture that earns a second look
    MAX_LOOKS = 3  # proposals per picture, best first
    ZOOMS = (2.0, 3.0, 4.0)  # side of the enlarged square / longer side of the box
    SEEN = 0.10  # an enlarged picture that scores the weapon lower counts as 0

    def __init__(
        self,
        model: str,
        confidence: float = 0.40,
        nms_iou: float = 0.45,
        image_size: int = 640,
        tiles: bool = False,
        weak_confidence: float | None = None,
        second_look: bool = False,
    ) -> None:
        if not 0.0 <= confidence <= 1.0:
            raise ValueError("confidence must be between 0 and 1")
        if weak_confidence is not None and not 0.0 <= weak_confidence <= confidence:
            raise ValueError("weak_confidence must be between 0 and confidence")
        if not 0.0 <= nms_iou <= 1.0:
            raise ValueError("nms_iou must be between 0 and 1")
        if tiles and second_look:
            raise ValueError("tiles and second_look were never measured together; choose one")
        if image_size <= 0:
            raise ValueError("image_size must be positive")

        import onnxruntime as ort

        self._model_path = model
        self._confidence = confidence
        self._floor = confidence if weak_confidence is None else weak_confidence
        self._nms_iou = nms_iou
        self._image_size = image_size
        self._tiles = tiles
        self._second_look = second_look
        self._session = ort.InferenceSession(
            model, providers=["CPUExecutionProvider"]
        )
        self._input_name = self._session.get_inputs()[0].name
        self._output_name = self._session.get_outputs()[0].name

    @staticmethod
    def tile_boxes(width: int, height: int) -> list[tuple[int, int, int, int]]:
        """Squares (x1, y1, x2, y2) as large as the short side, half overlapping, that cover the long side. A nearly
        square picture gets none: they would show the same as the whole picture."""
        short, long = min(width, height), max(width, height)
        if long < 1.15 * short:
            return []
        steps = int(np.ceil((long - short) / (short / 2)))
        starts = [round(i * (long - short) / steps) for i in range(steps + 1)]
        return [(o, 0, o + short, short) if width >= height else (0, o, short, o + short) for o in starts]

    def update(self, frame: np.ndarray) -> list[WeaponDetection]:
        if frame is None or frame.ndim != 3 or frame.shape[2] != 3:
            raise ValueError("frame must be a valid BGR image")

        if self._second_look:
            return self._look_twice(frame)
        height, width = frame.shape[:2]
        found = [self._detect(frame, self._floor)]
        for x1, y1, x2, y2 in self.tile_boxes(width, height) if self._tiles else []:
            boxes, scores, classes = self._detect(frame[y1:y2, x1:x2], self._floor)
            found.append((boxes + np.array([x1, y1, x1, y1], np.float32), scores, classes))
        return self._best(*(np.concatenate(part) for part in zip(*found, strict=True)), self._floor)

    def _look_twice(self, frame: np.ndarray) -> list[WeaponDetection]:
        height, width = frame.shape[:2]
        ids = {name: i for i, name in self.CLASS_NAMES.items()}
        boxes, scores, classes = [], [], []
        for proposal in self._best(*self._detect(frame, self.PROPOSE), self.PROPOSE)[:self.MAX_LOOKS]:
            seen = dict.fromkeys(ids, 0.0)
            for zoom in self.ZOOMS:
                x1, y1, x2, y2 = self.zoom_square(proposal.box, width, height, zoom)
                near = [d for d in self._best(*self._detect(frame[y1:y2, x1:x2], self.SEEN), self.SEEN)
                        if self._iou((d.box[0] + x1, d.box[1] + y1, d.box[2] + x1, d.box[3] + y1), proposal.box) >= 0.3]
                for name in seen:
                    seen[name] += max((d.score for d in near if d.weapon_class == name), default=0.0) / len(self.ZOOMS)
            name = max(seen, key=lambda n: seen[n])  # enlarged, the model also tells gun and knife apart better
            if seen[name] >= self._floor:
                boxes.append(proposal.box)
                scores.append(seen[name])
                classes.append(ids[name])
        return self._best(np.array(boxes, np.float32).reshape(-1, 4), np.array(scores, np.float32), np.array(classes, int), self._floor)

    @staticmethod
    def zoom_square(box: tuple[float, float, float, float], width: int, height: int, zoom: float) -> tuple[int, int, int, int]:
        """The part of the picture around a box: `zoom` times its longer side, at least 96 pixels, inside the picture."""
        side = max(zoom * max(box[2] - box[0], box[3] - box[1]), 96)
        w, h = int(min(side, width)), int(min(side, height))
        x = int(min(max(0, (box[0] + box[2]) / 2 - w / 2), width - w))
        y = int(min(max(0, (box[1] + box[3]) / 2 - h / 2), height - h))
        return x, y, x + w, y + h

    @staticmethod
    def _iou(a: tuple[float, ...], b: tuple[float, ...]) -> float:
        inter = max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
        union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
        return inter / union if union > 0 else 0.0

    def _best(self, boxes: np.ndarray, scores: np.ndarray, classes: np.ndarray, floor: float) -> list[WeaponDetection]:
        """One box per weapon and class (non-maximum suppression), best first."""
        import cv2

        detections: list[WeaponDetection] = []
        for class_id, weapon_class in self.CLASS_NAMES.items():
            mine = classes == class_id
            if not mine.any():
                continue
            xyxy, conf = boxes[mine], scores[mine]
            xywh = np.concatenate([xyxy[:, :2], xyxy[:, 2:] - xyxy[:, :2]], axis=1)
            kept = cv2.dnn.NMSBoxes(xywh.tolist(), conf.tolist(), floor, self._nms_iou)
            for i in np.asarray(kept, dtype=int).reshape(-1):
                score = float(conf[i])
                detections.append(WeaponDetection(weapon_class, tuple(float(v) for v in xyxy[i]), score, score < self._confidence))
        return sorted(detections, key=lambda item: item.score, reverse=True)

    def _detect(self, image: np.ndarray, floor: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """One model run: boxes (x1, y1, x2, y2 in pixels of `image`), scores and class ids from `floor` up."""
        import cv2

        h, w = image.shape[:2]
        size = self._image_size
        scale = min(size / w, size / h)
        resized_w, resized_h = round(w * scale), round(h * scale)
        pad_x, pad_y = (size - resized_w) // 2, (size - resized_h) // 2
        canvas = np.full((size, size, 3), 114, dtype=np.uint8)
        canvas[pad_y:pad_y + resized_h, pad_x:pad_x + resized_w] = cv2.resize(image, (resized_w, resized_h))
        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB)
        tensor = np.ascontiguousarray(rgb.transpose(2, 0, 1)[None], dtype=np.float32) / 255.0

        raw = self._session.run([self._output_name], {self._input_name: tensor})[0]
        if raw.ndim != 3 or raw.shape[0] != 1 or raw.shape[1] != 8:
            raise ValueError(f"Unexpected weapon model output shape: {raw.shape}")

        rows = raw[0].T
        classes = rows[:, 4:].argmax(axis=1)
        scores = rows[:, 4:].max(axis=1)
        keep = (scores >= floor) & np.isin(classes, list(self.CLASS_NAMES))
        rows, classes, scores = rows[keep], classes[keep], scores[keep]
        half = rows[:, 2:4] / 2
        boxes = (np.concatenate([rows[:, :2] - half, rows[:, :2] + half], axis=1) - [pad_x, pad_y, pad_x, pad_y]) / scale
        boxes = np.clip(boxes, 0, [w, h, w, h]).astype(np.float32)
        valid = (boxes[:, 2] > boxes[:, 0]) & (boxes[:, 3] > boxes[:, 1])
        return boxes[valid], scores[valid], classes[valid]

    def describe(self) -> str:
        return (
            f"{self._model_path} on CPU "
            f"(conf {self._confidence}, NMS IoU {self._nms_iou}{', tiles' if self._tiles else ''}{', second look' if self._second_look else ''})"
        )


@dataclass(frozen=True)
class WeaponResult:
    """One finished weapon check: the frame it was run on and what was found in it."""

    image: np.ndarray
    captured_at: object  # datetime of that frame
    detections: list[WeaponDetection]
    seconds: float


class BackgroundWeaponDetector:
    """Runs a weapon detector on its own thread so it never holds up person tracking and zone alerts.

    offer() hands over a frame and returns at once. Only the newest frame waits: a frame offered while the detector is
    still busy replaces the waiting one, which is counted as skipped. results() returns the checks finished since the
    last call, oldest first. The person pipeline therefore keeps its own pace; a slow detector only checks fewer frames.
    """

    def __init__(self, detector, name: str = "weapon-detector") -> None:
        import threading

        self._detector = detector
        self._cv = threading.Condition()
        self._waiting: tuple[np.ndarray, object] | None = None
        self._done: list[WeaponResult] = []
        self._closed = False
        self.checked = 0
        self.skipped = 0
        self.failures = 0
        self.last_seconds = 0.0
        self._thread = threading.Thread(target=self._run, name=name, daemon=True)
        self._thread.start()

    def offer(self, image: np.ndarray, captured_at) -> None:
        with self._cv:
            if self._waiting is not None:
                self.skipped += 1
            self._waiting = (image.copy(), captured_at)
            self._cv.notify()

    def results(self) -> list[WeaponResult]:
        with self._cv:
            done, self._done = self._done, []
        return done

    def clear(self) -> None:
        """Forget waiting and finished checks (the stream restarted: old frames must not raise new alerts)."""
        with self._cv:
            self._waiting = None
            self._done = []

    def _run(self) -> None:
        import logging
        import time

        log = logging.getLogger(__name__)
        while True:
            with self._cv:
                while self._waiting is None and not self._closed:
                    self._cv.wait()
                if self._closed:
                    return
                image, captured_at = self._waiting
                self._waiting = None
            t = time.perf_counter()
            try:
                found = self._detector.update(image)
            except Exception:  # noqa: BLE001 - one bad frame must not stop weapon checks or the pipeline
                self.failures += 1
                log.exception("weapon check failed")
                continue
            took = time.perf_counter() - t
            with self._cv:
                self.checked += 1
                self.last_seconds = took
                self._done.append(WeaponResult(image, captured_at, found, took))

    def close(self) -> None:
        with self._cv:
            self._closed = True
            self._cv.notify()
        self._thread.join(timeout=5)

    def describe(self) -> str:
        inner = getattr(self._detector, "describe", lambda: type(self._detector).__name__)()
        return f"{inner}, in the background"
