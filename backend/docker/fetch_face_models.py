"""Download the two OpenCV Zoo face models used by Registered People and check their SHA-256 (used by the Dockerfile;
the files are never committed). Usage: python docker/fetch_face_models.py <folder>"""

import hashlib
import sys
import urllib.request
from pathlib import Path

BASE = "https://github.com/opencv/opencv_zoo/raw/main/models/"
MODELS = {  # OpenCV Zoo, Apache-2.0 (YuNet) and Apache-2.0 (SFace); hashes checked 2026-12-27
    "face_detection_yunet_2023mar.onnx": ("face_detection_yunet/", "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),
    "face_recognition_sface_2021dec.onnx": ("face_recognition_sface/", "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79"),
}


def main(folder: str) -> int:
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    for name, (path, sha) in MODELS.items():
        with urllib.request.urlopen(BASE + path + name, timeout=300) as r:
            data = r.read()
        got = hashlib.sha256(data).hexdigest()
        if got != sha:
            print(f"{name}: SHA-256 {got} does not match {sha}", file=sys.stderr)
            return 1
        (out / name).write_bytes(data)
        print(f"{name}: {len(data)} bytes, SHA-256 ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1] if len(sys.argv) > 1 else "models"))
