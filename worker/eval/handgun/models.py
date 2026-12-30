"""The compared models, each as: picture (BGR) -> handgun boxes [score, x1, y1, x2, y2] in picture pixels.

Non-maximum suppression (IoU 0.45) is the same for all."""
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import openvino as ov

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from nigah_worker.detection import OnnxWeaponDetector  # noqa: E402

FLOOR = 0.03


DEVICE = "GPU"  # OpenVINO; "CPU" gives the same boxes, about five times slower on the test laptop


class Session:
    """An OpenVINO model with the two onnxruntime calls the decoders use."""

    def __init__(self, path: Path, shape: dict | None = None) -> None:
        core = ov.Core()
        core.set_property({"CACHE_DIR": str(path.parent / "cache")})
        m = core.read_model(str(path))
        if shape:
            m.reshape(shape)
        self.m = core.compile_model(m, DEVICE, {"PERFORMANCE_HINT": "LATENCY"})
        self.inputs, self.outputs = ([SimpleNamespace(name=p.any_name) for p in ps] for ps in (self.m.inputs, self.m.outputs))

    def get_inputs(self) -> list:
        return self.inputs

    def get_outputs(self) -> list:
        return self.outputs

    def run(self, names, feed: dict) -> list[np.ndarray]:
        r = self.m(feed)
        return [r[n] for n in names or [o.name for o in self.outputs]]


def suppress(scores: np.ndarray, boxes: np.ndarray, w: int, h: int) -> list[list[float]]:
    boxes = boxes.clip(0, [w, h, w, h])
    keep = cv2.dnn.NMSBoxes(np.concatenate([boxes[:, :2], boxes[:, 2:] - boxes[:, :2]], 1).tolist(), scores.tolist(), FLOOR, 0.45) if len(scores) else []
    return [[round(float(scores[i]), 3), *(round(float(v), 1) for v in boxes[i])] for i in np.asarray(keep, int).reshape(-1)]


def corners(b: np.ndarray, w: float, h: float) -> np.ndarray:
    return np.concatenate([b[:, :2] - b[:, 2:] / 2, b[:, :2] + b[:, 2:] / 2], 1) * [w, h, w, h]


class Connect:
    """ECE Connect T1, through the production decoder."""

    def __init__(self, path: Path) -> None:
        d = self.d = OnnxWeaponDetector.__new__(OnnxWeaponDetector)
        d._floor, d._confidence, d._nms_iou, d._image_size, d._tiles, d._second_look = FLOOR, FLOOR, 0.45, 640, False, False
        d._session = Session(path)
        d._input_name, d._output_name = d._session.get_inputs()[0].name, d._session.get_outputs()[0].name

    def __call__(self, image: np.ndarray) -> list[list[float]]:
        return [[round(d.score, 3), *(round(v, 1) for v in d.box)] for d in self.d.update(image) if d.weapon_class == "gun"]


class DFine:
    """D-FINE: 640x640 without keeping the shape, as its own preprocessor does. `gun` is the number of the gun class."""

    def __init__(self, path: Path, gun: int) -> None:
        self.s, self.gun = Session(path, {"pixel_values": [1, 3, 640, 640]}), gun
        self.sigmoid = self.s.get_outputs()[0].name == "logits"

    def __call__(self, image: np.ndarray) -> list[list[float]]:
        h, w = image.shape[:2]
        x = cv2.resize(image, (640, 640), interpolation=cv2.INTER_LINEAR)[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255
        scores, boxes = self.s.run(None, {"pixel_values": x})
        scores = scores[0]
        if self.sigmoid:
            scores = 1 / (1 + np.exp(-scores))
        keep = scores[:, self.gun] >= FLOOR  # every class has its own yes/no score
        return suppress(scores[keep, self.gun], corners(boxes[0][keep], w, h), w, h)


MEAN, STD = np.float32([0.48145466, 0.4578275, 0.40821073]), np.float32([0.26862954, 0.26130258, 0.27577711])


class Owl:
    """OWLv2 base: finds what a sentence names. The other sentences catch what is easily taken for a gun."""

    TEXT = ("a photo of a handgun", "a photo of a hand", "a photo of a phone", "a photo of a tool", "a photo of a bag")

    def __init__(self, path: Path) -> None:
        from tokenizers import Tokenizer
        self.s = Session(path, {"input_ids": [5, 16], "attention_mask": [5, 16], "pixel_values": [1, 3, 960, 960]})
        t = Tokenizer.from_file(str(path.parent / "owlv2-base-patch16-ensemble-ONNX-tokenizer.json")).compile()
        ids = [t.encode(x).ids[:16] for x in self.TEXT]
        self.ids = np.int64([[*i, *[0] * (16 - len(i))] for i in ids])
        self.mask = np.int64([[*[1] * len(i), *[0] * (16 - len(i))] for i in ids])

    def __call__(self, image: np.ndarray) -> list[list[float]]:
        h, w = image.shape[:2]
        side = max(h, w)
        c = np.full((side, side, 3), 128, np.uint8)
        c[:h, :w] = image
        x = (cv2.resize(c, (960, 960), interpolation=cv2.INTER_AREA)[:, :, ::-1].astype(np.float32) / 255 - MEAN) / STD
        out = dict(zip([o.name for o in self.s.get_outputs()], self.s.run(None, {"input_ids": self.ids, "attention_mask": self.mask, "pixel_values": x.transpose(2, 0, 1)[None]}), strict=True))
        scores = 1 / (1 + np.exp(-out["logits"][0]))
        keep = (scores.argmax(1) == 0) & (scores[:, 0] >= FLOOR)
        return suppress(scores[keep, 0], corners(out["pred_boxes"][0][keep], side, side), w, h)


MODELS = {
    "connect-t1": lambda d: Connect(d / "connect-t1.onnx"),
    "tinylens-small": lambda d: DFine(d / "tiny-small.onnx", 0),
    "tinylens-base": lambda d: DFine(d / "tiny-base.onnx", 0),
    "dfine-o365-s": lambda d: DFine(d / "o365-s.onnx", 148),
    "dfine-o365-m": lambda d: DFine(d / "o365-m.onnx", 148),
    "dfine-o365-l": lambda d: DFine(d / "o365-l.onnx", 148),
    "owlv2-base": lambda d: Owl(d / "owlv2-q8.onnx"),
}


if __name__ == "__main__":  # python models.py <folder of models> <picture>: boxes and speed
    im = cv2.imread(sys.argv[2])
    for name in sys.argv[3:] or MODELS:
        m = MODELS[name](Path(sys.argv[1]))
        m(im)
        t = []
        for _ in range(5):
            a = time.perf_counter()
            r = m(im)
            t.append(time.perf_counter() - a)
        print(f"{name:15} {1000 * np.median(t):6.0f} ms", [b for b in r if b[0] >= 0.1][:3], flush=True)
        del m
