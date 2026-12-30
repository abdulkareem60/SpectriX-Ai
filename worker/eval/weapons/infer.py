"""Run the weapon model (and the person model) once over the evaluation set and keep every raw box, so that thresholds,
confirmation rules and views can be compared afterwards in seconds (score.py).

    python infer.py <media folder> --weapon model.onnx --person yolo26s.onnx --out <folder> [--split tuning] [--only photos|<video id>]

The production decoder (nigah_worker.detection) does the model work. Per picture, one JSON line:
  size, people [score, x1, y1, x2, y2], and per view the raw boxes [class, score, x1, y1, x2, y2] in picture pixels:
  full   the whole picture (what runs today)
  tiles  three overlapping squares of the full height (WEAPON_TILES)
  z      a second look: for each box of the whole picture, squares of 2, 3 and 4 times its size are enlarged and checked
         again; one row per box [class, score, x1, y1, x2, y2, [gun, knife] at 2x, [gun, knife] at 3x, [gun, knife] at 4x]
         (with --views z the rows of an earlier run get this added, in <name>.z.jsonl)
  p<k>   one square per person, side = k x the person's height or width, whichever is larger
Resumable, one process, about 400 MB of memory."""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from nigah_worker.detection import OnnxWeaponDetector  # noqa: E402

FLOOR = 0.10
SCALES = (0.5, 0.8, 1.2)
MAX_PEOPLE = 6  # most confident first
ZOOMS = (2.0, 3.0, 4.0)
LOOK_AGAIN = 0.15  # lowest score of the whole picture that earns a second look
MAX_LOOKS = 6  # best first
FPS = 5.0  # pictures a second kept from videos; production checks about 10


def session(path: str, threads: int) -> ort.InferenceSession:
    o = ort.SessionOptions()
    o.intra_op_num_threads, o.enable_cpu_mem_arena, o.enable_mem_pattern = threads, False, False
    return ort.InferenceSession(path, o, providers=["CPUExecutionProvider"])


class People:
    """yolo26s exported to ONNX, output [1, 84, 8400]; same confidence and NMS IoU as the live worker (0.35, 0.5)."""

    def __init__(self, path: str, threads: int) -> None:
        self.s = session(path, threads)
        self.name = self.s.get_inputs()[0].name

    def __call__(self, image: np.ndarray, conf: float = 0.35) -> list[list[float]]:
        h, w = image.shape[:2]
        k = min(640 / w, 640 / h)
        rw, rh = round(w * k), round(h * k)
        px, py = (640 - rw) // 2, (640 - rh) // 2
        c = np.full((640, 640, 3), 114, np.uint8)
        c[py:py + rh, px:px + rw] = cv2.resize(image, (rw, rh))
        out = self.s.run(None, {self.name: np.ascontiguousarray(c[:, :, ::-1].transpose(2, 0, 1)[None], np.float32) / 255})[0][0].T
        out = out[(out[:, 4] >= conf) & (out[:, 4:].argmax(1) == 0)]
        if not len(out):
            return []
        b = (np.concatenate([out[:, :2] - out[:, 2:4] / 2, out[:, :2] + out[:, 2:4] / 2], 1) - [px, py, px, py]) / k
        keep = np.asarray(cv2.dnn.NMSBoxes(np.concatenate([b[:, :2], b[:, 2:] - b[:, :2]], 1).tolist(), out[:, 4].tolist(), conf, 0.5), int).reshape(-1)
        out, b = out[keep], b[keep]
        b[:, [0, 2]], b[:, [1, 3]] = b[:, [0, 2]].clip(0, w), b[:, [1, 3]].clip(0, h)
        return [[round(float(s), 3), *(round(float(v), 1) for v in x)] for s, x in zip(out[:, 4], b, strict=True)][:MAX_PEOPLE]


def squares(people: list[list[float]], w: int, h: int, scale: float) -> list[tuple[int, int, int, int]]:
    out = []
    for _, x1, y1, x2, y2 in people:
        side = int(min(max(scale * max(x2 - x1, y2 - y1), 160), max(w, h)))
        # the upper part of the body: hands are above the knees
        cx, cy = (x1 + x2) / 2, y1 + min((y2 - y1) / 2, side / 2)
        sw, sh = min(side, w), min(side, h)
        a, b = int(min(max(0, cx - sw / 2), w - sw)), int(min(max(0, cy - sh / 2), h - sh))
        out.append((a, b, a + sw, b + sh))
    return out


def square(box: list[float], w: int, h: int, zoom: float) -> tuple[int, int, int, int]:
    side = max(zoom * max(box[2] - box[0], box[3] - box[1]), 96)
    sw, sh = int(min(side, w)), int(min(side, h))
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    a, b = int(min(max(0, cx - sw / 2), w - sw)), int(min(max(0, cy - sh / 2), h - sh))
    return a, b, a + sw, b + sh


def overlap(a, b) -> float:
    i = max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i + 1e-9)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("media", type=Path)
    p.add_argument("--weapon", required=True)
    p.add_argument("--person", help="only for the p views")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--split", choices=("tuning", "final"), default="tuning")
    p.add_argument("--only")
    p.add_argument("--seconds", type=float, default=1e9)
    p.add_argument("--views", default="full,tiles," + ",".join(f"p{k}" for k in SCALES), help="which views to keep")
    p.add_argument("--threads", type=int, default=4)
    a = p.parse_args()
    cv2.setNumThreads(1)
    a.out.mkdir(parents=True, exist_ok=True)

    weapon = OnnxWeaponDetector.__new__(OnnxWeaponDetector)  # the production decoder with a memory-saving session
    weapon._floor, weapon._confidence, weapon._nms_iou, weapon._image_size, weapon._tiles, weapon._second_look = FLOOR, FLOOR, 0.45, 640, False, False
    weapon._session = session(a.weapon, a.threads)
    weapon._input_name, weapon._output_name = weapon._session.get_inputs()[0].name, weapon._session.get_outputs()[0].name
    views = a.views.split(",")
    earlier: dict = {}
    people, start = People(a.person, a.threads) if any(v[0] == "p" for v in views) else None, time.monotonic()

    def boxes(image: np.ndarray, views: list[tuple[int, int, int, int]]) -> list[list]:
        r = []
        for x1, y1, x2, y2 in views:
            r += [[d.weapon_class, round(d.score, 3), *(round(v + o, 1) for v, o in zip(d.box, (x1, y1, x1, y1), strict=True))]
                  for d in weapon.update(image[y1:y2, x1:x2])]
        return r

    def second_look(image: np.ndarray, found: list[list]) -> list[list]:
        h, w = image.shape[:2]
        out = []
        for b in sorted((b for b in found if b[1] >= LOOK_AGAIN), key=lambda b: -b[1])[:MAX_LOOKS]:
            row = list(b)
            for z in ZOOMS:
                seen = [x for x in boxes(image, [square(b[2:], w, h, z)]) if overlap(x[2:], b[2:]) >= 0.3]
                row.append([max((x[1] for x in seen if x[0] == c), default=0.0) for c in ("gun", "knife")])
            out.append(row)
        return out

    def analyse(image: np.ndarray, key=None) -> dict:
        h, w = image.shape[:2]
        if views == ["z"]:
            return {"z": second_look(image, earlier[key]["full"])}
        who = people(image) if people else []
        r = {"size": [w, h], "people": who, "full": boxes(image, [(0, 0, w, h)])}
        if "z" in views:
            r["z"] = second_look(image, r["full"])
        if "tiles" in views:
            r["tiles"] = boxes(image, weapon.tile_boxes(w, h))
        for k in (v[1:] for v in views if v[0] == "p"):
            r[f"p{k}"] = boxes(image, squares(who, w, h, float(k)))
        return r

    def run(name: str, items) -> None:
        nonlocal earlier
        out = a.out / f"{name}.jsonl"
        if views == ["z"]:
            earlier = {r["id"]: r for r in map(json.loads, open(out))}
            out = a.out / f"{name}.z.jsonl"
        done = {json.loads(line)["id"] for line in open(out)} if out.exists() else set()
        with open(out, "a") as f:
            for key, load in items:
                if time.monotonic() - start > a.seconds:
                    break
                if key in done or (views == ["z"] and key not in earlier):
                    load(skip=True)
                    continue
                image = load()
                if image is not None:
                    f.write(json.dumps({"id": key, **analyse(image, key)}) + "\n")
                    f.flush()
                    done.add(key)
        print(name, len(done), f"{time.monotonic() - start:.0f}s", flush=True)

    if a.only in (None, "photos"):
        def photo(x):
            def load(skip=False):
                if skip:
                    return None
                im = cv2.imread(str(a.media / x["file"]))
                if im is None:
                    return None
                k = min(1.0, 1280 / max(im.shape[:2]))  # the camera page sends 1280x720
                return cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA) if k < 1 else im
            return load
        run(f"photos-{a.split}", ((x["id"], photo(x)) for x in json.load(open(HERE / "photos.json"))[a.split]))

    for v in json.load(open(HERE / "videos.json")):
        if v["split"] != a.split or a.only not in (None, v["id"]):
            continue
        for n, (t0, t1) in enumerate(v.get("parts", [])):
            crop = v.get("crops", {}).get(str(n), "")
            source = HERE.parents[2] / v["file"][5:] if v["file"].startswith("repo:") else a.media / v["file"]
            vf = f"fps={FPS}," + (crop + "," if crop else "") + "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:-1:-1"
            cmd = ["ffmpeg", "-v", "error", "-threads", "1", "-ss", str(t0), "-t", str(t1 - t0), "-i", str(source),
                   "-vf", vf, "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
            with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
                def frames(proc=proc, t0=t0):
                    for i in range(int((t1 - t0) * FPS) + 2):
                        def load(skip=False):
                            b = proc.stdout.read(1280 * 720 * 3)
                            return None if skip or len(b) < 1280 * 720 * 3 else np.frombuffer(b, np.uint8).reshape(720, 1280, 3)
                        yield round(t0 + i / FPS, 3), load
                run(f"{v['id']}-{n}", frames())
                proc.kill()


if __name__ == "__main__":
    main()
