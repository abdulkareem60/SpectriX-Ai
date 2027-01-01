"""Person detection on a Modal T4 GPU (optional: [detector] backend = "modal").

The app is ephemeral: it exists only inside `gpu_detector()`, so nothing stays deployed and the GPU stops when the
worker stops. Calls go through the signed-in Modal client (`modal setup`), so there is no public web address and no
key in this repository. The container gets one JPEG per call, returns boxes and stores nothing.

Cost guards: one container at most, stopped 60 s after the last frame, and the worker ends the session after
`remote_max_minutes` (see remote_detection.py).
"""

import queue
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import modal

APP_NAME = "spectrix-live-detection"
REGIONS = ["ap", "me"]  # nearest to Pakistan with free T4s (India had none on 2026-12-12); billed at 1.15x
ROUTING_REGION = "ap-south"  # frames enter Modal in Mumbai instead of the default, Virginia
REMOTE_MODEL = "/models/model.pt"


def build_app(model_path: str, regions: list[str] | None = None) -> tuple[modal.App, type]:
    weights = Path(model_path)
    if weights.suffix != ".pt" or not weights.is_file():
        raise ValueError(f"backend = \"modal\" needs a local .pt file, not {model_path!r}")
    image = (
        modal.Image.debian_slim(python_version="3.14")
        .apt_install("libgl1", "libglib2.0-0", "libxcb1", "libsm6", "libxext6")
        .pip_install("torch==2.15.0", "torchvision==0.29.2", "ultralytics==8.4.210", "opencv-python==5.0.0.93", "numpy==2.5.4")
        .env({"YOLO_OFFLINE": "true", "YOLO_CONFIG_DIR": "/tmp"})
        .add_local_file(weights, REMOTE_MODEL)
    )
    app = modal.App(APP_NAME, include_source=False)

    @app.cls(
        image=image, gpu="T4", cpu=2.0, memory=4096, region=regions or REGIONS, routing_region=ROUTING_REGION,
        min_containers=0, max_containers=1, scaledown_window=60, timeout=60, startup_timeout=300,
        block_network=True, restrict_modal_access=True, serialized=True,
    )
    @modal.concurrent(max_inputs=8)
    class Detector:
        @modal.enter()
        def load(self) -> None:
            import threading  # the class is sent to Modal on its own, so it imports what it needs here

            import numpy as np
            from ultralytics import YOLO

            self.lock = threading.Lock()  # a YOLO predictor handles one image at a time
            self.model = YOLO("/models/model.pt")
            for _ in range(3):
                self.model.predict(np.zeros((480, 640, 3), np.uint8), imgsz=640, device=0, verbose=False)

        @modal.method()
        def info(self) -> dict:
            import os

            import torch

            return {"gpu": torch.cuda.get_device_name(0), "torch": torch.__version__,
                    "cloud": os.environ.get("MODAL_CLOUD_PROVIDER"), "region": os.environ.get("MODAL_REGION")}

        @modal.method()
        def detect(self, jpeg: bytes, conf: float, iou: float, imgsz: int) -> dict:
            import time

            import cv2
            import numpy as np

            t0 = time.perf_counter()
            img = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
            if img is None:
                raise ValueError("not a JPEG")
            with self.lock:
                t1 = time.perf_counter()
                boxes = self.model.predict(img, classes=[0], conf=conf, iou=iou, imgsz=imgsz, device=0, verbose=False)[0].boxes
                data = boxes.data.cpu().tolist()  # x1 y1 x2 y2 conf cls, in pixels of the sent frame
            t2 = time.perf_counter()
            return {"boxes": data, "infer_ms": (t2 - t1) * 1000, "total_ms": (t2 - t0) * 1000}

    return app, Detector


@contextmanager
def gpu_detector(model_path: str, regions: list[str] | None = None, start_timeout: float = 240.0) -> Iterator[tuple[Callable[..., dict], dict]]:
    """Start the GPU, yield (detect(jpeg, conf, iou, imgsz), info), and stop the app on the way out.

    Raises TimeoutError if no T4 becomes free within `start_timeout` seconds (waiting itself is not billed)."""
    app, detector_cls = build_app(model_path, regions)
    with app.run():
        detector = detector_cls()
        started: queue.Queue = queue.Queue()

        def start() -> None:
            try:
                started.put(detector.info.remote())
            except BaseException as e:  # noqa: BLE001 - raised again below
                started.put(e)

        threading.Thread(target=start, name="modal-start", daemon=True).start()
        try:
            info = started.get(timeout=start_timeout)
        except queue.Empty:
            raise TimeoutError(f"no Modal T4 became available in {regions or REGIONS} within {start_timeout:g} s") from None
        if isinstance(info, BaseException):
            raise info
        yield detector.detect.remote, info
