"""Face templates for enrolment, and the comparison used for matching.

The models are OpenCV's YuNet face detector and SFace embedding (OpenCV model zoo, MIT / Apache-2.0). They are not in
the repository: FACE_MODEL_DIR points at a folder holding face_detection_yunet_2023mar.onnx and
face_recognition_sface_2021dec.onnx. Without it, enrolment answers 503 and everything else keeps working.
The worker uses the same two files (worker/nigah_worker/faces.py), so templates and samples are comparable.
"""

import math
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from ..schemas.people import FACE_MODEL

DETECTOR_FILE = "face_detection_yunet_2023mar.onnx"
EMBEDDER_FILE = "face_recognition_sface_2021dec.onnx"
MIN_ENROL_WIDTH = 80  # px across the face; enrolment photos are taken close up, so ask for a good one
MIN_ENROL_SCORE = 0.9


@dataclass(frozen=True)
class FoundFace:
    embedding: list[float]  # unit length
    width_px: int
    score: float
    crop_jpeg: bytes  # the aligned 112 x 112 face, shown to the operator beside a match


class FaceEngine(Protocol):
    model: str

    def faces(self, image: bytes) -> list[FoundFace]:
        """Every face in an encoded image (JPEG or PNG). Raises ValueError if it is not a picture."""
        ...


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def unit(v: list[float]) -> list[float]:
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [round(x / n, 6) for x in v]


class OpenCvFaceEngine:
    model = FACE_MODEL

    def __init__(self, model_dir: str) -> None:
        self._dir = Path(model_dir)
        for name in (DETECTOR_FILE, EMBEDDER_FILE):
            if not (self._dir / name).is_file():
                raise FileNotFoundError(f"{name} is not in FACE_MODEL_DIR")
        self._lock = threading.Lock()  # the OpenCV objects are not thread-safe
        self._det = self._rec = None

    def faces(self, image: bytes) -> list[FoundFace]:
        import cv2
        import numpy as np

        img = cv2.imdecode(np.frombuffer(image, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            raise ValueError("not a JPEG or PNG picture")
        with self._lock:
            if self._det is None:
                self._det = cv2.FaceDetectorYN.create(str(self._dir / DETECTOR_FILE), "", (320, 320), 0.6)
                self._rec = cv2.FaceRecognizerSF.create(str(self._dir / EMBEDDER_FILE), "")
            self._det.setInputSize((img.shape[1], img.shape[0]))
            _, found = self._det.detect(img)
            out = []
            for f in [] if found is None else found:
                aligned = self._rec.alignCrop(img, f)
                feature = self._rec.feature(aligned).flatten().tolist()
                ok, jpg = cv2.imencode(".jpg", aligned, [cv2.IMWRITE_JPEG_QUALITY, 85])
                out.append(FoundFace(unit(feature), int(round(float(f[2]))), round(float(f[14]), 4), jpg.tobytes() if ok else b""))
        return out
