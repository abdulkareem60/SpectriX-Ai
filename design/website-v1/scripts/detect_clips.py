"""Run the SpectriX worker's detector settings (YOLO26s + ByteTrack, worker/config/worker.example.toml) on
licensed clips and store every box, so website assets show real detector output, never drawn-on boxes.

usage: python detect_clips.py <model.pt> <tracker.yaml> <out_dir> clip1.mp4 [clip2.mp4 ...]
Output: <out_dir>/<clip stem>.json = {"fps", "width", "height", "frames": [[[track, x, y, w, h, conf], ...], ...]}
(pixel coordinates of the input clip, top-left x/y).
"""
import json
import os
import sys

import cv2
from ultralytics import YOLO

model_path, tracker, out_dir, *clips = sys.argv[1:]
os.makedirs(out_dir, exist_ok=True)

for clip in clips:
    model = YOLO(model_path)  # fresh tracker state per clip
    cap = cv2.VideoCapture(clip)
    fps = cap.get(cv2.CAP_PROP_FPS)
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frames = []
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        r = model.track(frame, persist=True, classes=[0], conf=0.35, iou=0.5, imgsz=640,
                        tracker=tracker, device="cpu", verbose=False)[0]
        boxes = []
        if r.boxes is not None and r.boxes.id is not None:
            for (x1, y1, x2, y2), tid, c in zip(r.boxes.xyxy.tolist(), r.boxes.id.int().tolist(), r.boxes.conf.tolist()):
                boxes.append([tid, round(x1, 1), round(y1, 1), round(x2 - x1, 1), round(y2 - y1, 1), round(c, 3)])
        frames.append(boxes)
    cap.release()
    stem = os.path.splitext(os.path.basename(clip))[0]
    with open(os.path.join(out_dir, stem + ".json"), "w") as f:
        json.dump({"fps": fps, "width": w, "height": h, "model": os.path.basename(model_path), "frames": frames}, f)
    ids = {b[0] for fr in frames for b in fr}
    print(stem, len(frames), "frames", len(ids), "tracks", flush=True)
