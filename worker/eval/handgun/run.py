"""Runs the models once over a part of the data and keeps every raw handgun box (score 0.03 and up). Resumable per file.

    python run.py <media folder> <part> --models connect-t1,tinylens-base [--seconds 600]

Parts: photos, clips (../weapons, development), meva-development, meva-test, uclm-test.
Videos: 2 pictures a second, scaled into 1280x720 as the camera page sends them.
Writes <media>/handgun-boxes/<model>/<part>.jsonl, one line per photo or video: {"id", "size", "t": [...], "guns": [...]}."""
import argparse
import json
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from models import MODELS

HERE = Path(__file__).resolve().parent
OLD = HERE.parent / "weapons"
FPS = 2


def pictures(source: Path, t0: float = 0, seconds: float | None = None, crop: str = ""):
    vf = f"fps={FPS}," + (crop + "," if crop else "") + "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:-1:-1"
    cmd = ["ffmpeg", "-v", "error", "-threads", "2", *(["-ss", str(t0)] if t0 else []), *(["-t", str(seconds)] if seconds else []),
           "-i", str(source), "-an", "-vf", vf, "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as p:
        n = 0
        while len(b := p.stdout.read(1280 * 720 * 3)) == 1280 * 720 * 3:
            yield round(t0 + n / FPS, 3), np.frombuffer(b, np.uint8).reshape(720, 1280, 3)
            n += 1


def photo(path: Path):
    im = cv2.imread(str(path))
    k = min(1.0, 1280 / max(im.shape[:2]))
    yield 0.0, cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA) if k < 1 else im


def items(media: Path, part: str):
    """(name, function that gives the pictures)"""
    if part == "photos":
        for split, xs in json.loads((OLD / "photos.json").read_text()).items():
            for x in xs:
                yield f"{split}/{x['id']}", lambda x=x: photo(media / x["file"])
    elif part == "clips":
        for v in json.loads((OLD / "videos.json").read_text()):
            source = HERE.parents[2] / v["file"][5:] if v["file"].startswith("repo:") else media / v["file"]
            for n, (a, b) in enumerate(v.get("parts", [])):
                yield f"{v['id']}-{n}", lambda s=source, a=a, b=b, c=v.get("crops", {}).get(str(n), ""): pictures(s, a, b - a, c)
    elif part.startswith("meva-"):
        for c in json.loads((HERE / "meva.json").read_text()):
            if c["split"] == part[5:]:
                f = media / "meva" / c["url"].rsplit("/", 1)[1]
                yield f.stem, lambda f=f: pictures(f)
    else:
        root = media / "fresh" / "uclm"
        for f in sorted(p for p in root.rglob("*") if p.suffix.lower() in (".mp4", ".avi", ".mov", ".mkv")):
            yield f.relative_to(root).as_posix(), lambda f=f: pictures(f)


def ahead(it, size: int = 8):
    q: queue.Queue = queue.Queue(size)

    def fill() -> None:
        for x in it:
            q.put(x)
        q.put(None)
    threading.Thread(target=fill, daemon=True).start()
    while (x := q.get()) is not None:
        yield x


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("media", type=Path)
    p.add_argument("part")
    p.add_argument("--models", required=True)
    p.add_argument("--seconds", type=float, default=1e9)
    p.add_argument("--every", type=int, default=1, help="only every n-th photo or video (screening of slow models)")
    a = p.parse_args()
    cv2.setNumThreads(1)
    models = {n: MODELS[n](a.media / "models") for n in a.models.split(",")}
    outs = {n: a.media / "handgun-boxes" / n / f"{a.part}.jsonl" for n in models}
    done = {}
    for n, f in outs.items():
        f.parent.mkdir(parents=True, exist_ok=True)
        done[n] = {json.loads(line)["id"] for line in open(f)} if f.exists() else set()
    start, count = time.monotonic(), 0
    todo = [x for i, x in enumerate(items(a.media, a.part)) if i % a.every == 0]
    for i, (name, load) in enumerate(todo):
        run = [n for n in models if name not in done[n]]
        if not run:
            continue
        if time.monotonic() - start > a.seconds:
            print("stopped at", i, "of", len(todo))
            sys.exit(3)
        rows = {n: [] for n in run}
        ts, size = [], None
        for t, im in ahead(load()):
            ts.append(t)
            size = [im.shape[1], im.shape[0]]
            for n in run:
                rows[n].append(models[n](im))
        if not ts:
            print("no pictures:", name, flush=True)
            continue
        for n in run:
            with open(outs[n], "a") as f:
                f.write(json.dumps({"id": name, "size": size, "t": ts, "guns": rows[n]}) + "\n")
        count += len(ts)
    print(f"{a.part}: {len(todo)} files, {count} new pictures, {time.monotonic() - start:.0f} s", flush=True)


if __name__ == "__main__":
    main()
