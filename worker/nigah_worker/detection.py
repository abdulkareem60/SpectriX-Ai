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


class OnnxWeaponDetector:
    """Independent CPU ONNX detector for gun and knife classes."""

    CLASS_NAMES = {0: "gun", 3: "knife"}

    def __init__(
        self,
        model: str,
        confidence: float = 0.40,
        nms_iou: float = 0.45,
        image_size: int = 640,
    ) -> None:
        if not 0.0 <= confidence <= 1.0:
            raise ValueError("confidence must be between 0 and 1")
        if not 0.0 <= nms_iou <= 1.0:
            raise ValueError("nms_iou must be between 0 and 1")
        if image_size <= 0:
            raise ValueError("image_size must be positive")

        import onnxruntime as ort

        self._model_path = model
        self._confidence = confidence
        self._nms_iou = nms_iou
        self._image_size = image_size
        self._session = ort.InferenceSession(
            model, providers=["CPUExecutionProvider"]
        )
        self._input_name = self._session.get_inputs()[0].name
        self._output_name = self._session.get_outputs()[0].name

    def update(self, frame: np.ndarray) -> list[WeaponDetection]:
        import cv2

        if frame is None or frame.ndim != 3 or frame.shape[2] != 3:
            raise ValueError("frame must be a valid BGR image")

        original_h, original_w = frame.shape[:2]
        size = self._image_size
        scale = min(size / original_w, size / original_h)
        resized_w = round(original_w * scale)
        resized_h = round(original_h * scale)

        resized = cv2.resize(frame, (resized_w, resized_h))
        pad_x = (size - resized_w) // 2
        pad_y = (size - resized_h) // 2
        canvas = np.full((size, size, 3), 114, dtype=np.uint8)
        canvas[pad_y:pad_y + resized_h, pad_x:pad_x + resized_w] = resized

        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB)
        tensor = np.ascontiguousarray(
            rgb.transpose(2, 0, 1)[None], dtype=np.float32
        ) / 255.0

        raw = self._session.run(
            [self._output_name], {self._input_name: tensor}
        )[0]

        if raw.ndim != 3 or raw.shape[0] != 1 or raw.shape[1] != 8:
            raise ValueError(f"Unexpected weapon model output shape: {raw.shape}")

        predictions = raw[0].T
        candidates: dict[str, list[tuple[list[float], float]]] = {
            "gun": [],
            "knife": [],
        }

        for row in predictions:
            class_scores = row[4:]
            class_id = int(np.argmax(class_scores))
            score = float(class_scores[class_id])

            weapon_class = self.CLASS_NAMES.get(class_id)
            if weapon_class is None or score < self._confidence:
                continue

            center_x, center_y, box_w, box_h = map(float, row[:4])
            x1 = (center_x - box_w / 2 - pad_x) / scale
            y1 = (center_y - box_h / 2 - pad_y) / scale
            x2 = (center_x + box_w / 2 - pad_x) / scale
            y2 = (center_y + box_h / 2 - pad_y) / scale

            x1 = max(0.0, min(float(original_w), x1))
            y1 = max(0.0, min(float(original_h), y1))
            x2 = max(0.0, min(float(original_w), x2))
            y2 = max(0.0, min(float(original_h), y2))

            if x2 <= x1 or y2 <= y1:
                continue

            candidates[weapon_class].append(
                ([x1, y1, x2 - x1, y2 - y1], score)
            )

        detections: list[WeaponDetection] = []
        for weapon_class, items in candidates.items():
            if not items:
                continue

            boxes = [item[0] for item in items]
            scores = [item[1] for item in items]
            kept = cv2.dnn.NMSBoxes(
                boxes, scores, self._confidence, self._nms_iou
            )

            for index in np.asarray(kept).reshape(-1):
                x, y, w, h = boxes[int(index)]
                detections.append(
                    WeaponDetection(
                        weapon_class=weapon_class,
                        box=(x, y, x + w, y + h),
                        score=scores[int(index)],
                    )
                )

        return sorted(detections, key=lambda item: item.score, reverse=True)

    def describe(self) -> str:
        return (
            f"{self._model_path} on CPU "
            f"(conf {self._confidence}, NMS IoU {self._nms_iou})"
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
