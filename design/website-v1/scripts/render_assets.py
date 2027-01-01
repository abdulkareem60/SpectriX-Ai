"""Render SpectriX AI website assets from the credited MEVA clips and the project's stored detector output.

Detections are the project's YOLO26s + ByteTrack results stored in frontend/public/footage/*.json.
The restricted-zone rule (body centre inside polygon, 3-frame confirm, 5-frame exit) is replayed offline
on those detections; zones are drawn for demonstration. Nothing here is generated or simulated imagery.
"""
import json, os, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

SRC = sys.argv[1]   # footage folder
OUT = sys.argv[2]   # output folder
os.makedirs(OUT, exist_ok=True)

CYAN = (101, 217, 232)
RED = (255, 107, 107)
AMBER = (241, 196, 111)
INK = (11, 16, 23)
F_SEMI = "C:/Windows/Fonts/seguisb.ttf"
F_REG = "C:/Windows/Fonts/segoeui.ttf"


def font(size, semi=True):
    return ImageFont.truetype(F_SEMI if semi else F_REG, size)


def load(clip):
    d = json.load(open(os.path.join(SRC, clip + ".json")))
    return d["fps"], d["frames"]


def frame_at(clip, t):
    cap = cv2.VideoCapture(os.path.join(SRC, clip + ".mp4"))
    cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
    ok, f = cap.read()
    cap.release()
    return Image.fromarray(cv2.cvtColor(f, cv2.COLOR_BGR2RGB))


def inside(poly, x, y):
    return cv2.pointPolygonTest(np.array(poly, np.float32), (x, y), False) >= 0


def replay_rule(frames, poly, confirm=3, exit_n=5):
    """Return per-frame set of track ids considered inside, and list of (frame, track) entries."""
    state, run_in, run_out, inside_sets, entries = {}, {}, {}, [], []
    for i, boxes in enumerate(frames):
        seen = set()
        for t, x, y, w, h, c in boxes:
            seen.add(t)
            cin = inside(poly, x + w / 2, y + h / 2)
            if cin:
                run_in[t] = run_in.get(t, 0) + 1; run_out[t] = 0
                if not state.get(t) and run_in[t] >= confirm:
                    state[t] = True; entries.append((i, t))
            else:
                run_out[t] = run_out.get(t, 0) + 1; run_in[t] = 0
                if state.get(t) and run_out[t] >= exit_n:
                    state[t] = False
        inside_sets.append({t for t, v in state.items() if v})
    return inside_sets, entries


def dashed_poly(dr, pts, color, width, dash=14, gap=9):
    for a, b in zip(pts, pts[1:] + pts[:1]):
        a, b = np.array(a, float), np.array(b, float)
        L = np.linalg.norm(b - a); u = (b - a) / L; s = 0.0
        while s < L:
            e = min(s + dash, L)
            dr.line([tuple(a + u * s), tuple(a + u * e)], fill=color, width=width)
            s = e + gap


def label(dr, x, y, text, bg, fg=INK, size=18):
    f = font(size)
    l, t, r, b = dr.textbbox((0, 0), text, font=f)
    w, h = r - l + 16, b - t + 10
    y = max(0, y - h)
    dr.rounded_rectangle([x, y, x + w, y + h], radius=4, fill=bg)
    dr.text((x + 8, y + 5 - t), text, font=f, fill=fg)


def draw(img, boxes, poly=None, zone_name=None, inside_ids=(), count=None, scale=1.0, show_conf=True):
    W, H = img.size
    over = Image.new("RGBA", img.size, (0, 0, 0, 0))
    od = ImageDraw.Draw(over)
    if poly:
        pts = [(x * W, y * H) for x, y in poly]
        od.polygon(pts, fill=AMBER + (38,))
    img = Image.alpha_composite(img.convert("RGBA"), over)
    dr = ImageDraw.Draw(img)
    if poly:
        pts = [(x * W, y * H) for x, y in poly]
        dashed_poly(dr, pts, AMBER, max(2, int(3 * scale)))
        if zone_name:
            mx = min(p[0] for p in pts); my = min(p[1] for p in pts)
            label(dr, mx + 6, my + 34 * scale, zone_name, AMBER, size=int(18 * scale))
    for t, x, y, w, h, c in boxes:
        col = RED if t in inside_ids else CYAN
        x0, y0, x1, y1 = x * W, y * H, (x + w) * W, (y + h) * H
        dr.rectangle([x0, y0, x1, y1], outline=col, width=max(2, int(3 * scale)))
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        dr.ellipse([cx - 4 * scale, cy - 4 * scale, cx + 4 * scale, cy + 4 * scale], fill=col)
        txt = f"Person {c:.2f}" if show_conf else "Person"
        if t in inside_ids:
            txt = "In zone"
        label(dr, x0, y0 - 2, txt, col, size=int(15 * scale))
    if count is not None:
        label(dr, 24 * scale, 24 * scale + 40 * scale, count, (255, 255, 255), size=int(20 * scale))
    return img.convert("RGB")


def save(img, name, q=82):
    p = os.path.join(OUT, name)
    img.save(p, "JPEG", quality=q, optimize=True, progressive=True)
    return p


report = {}

# ---- Hero: loading dock, restricted bay on the left -------------------------
ZONE = [(0.0, 0.50), (0.30, 0.50), (0.34, 0.86), (0.0, 0.86)]
fps, frames = load("loading-dock")
ins, entries = replay_rule(frames, ZONE)
report["loading-dock entries (detector frame, track)"] = entries
first = entries[0][0]
before = max(0, first - 40)
while not frames[before]:
    before += 1
for name, i in [("hero-1-watching", before), ("hero-2-entry", first)]:
    img = frame_at("loading-dock", i / fps).resize((1600, 900), Image.LANCZOS)
    out = draw(img, frames[i], ZONE, "Restricted: loading bay", ins[i], scale=1.25)
    save(out, f"{name}-1600x900.jpg")
    save(out.resize((800, 450), Image.LANCZOS), f"{name}-800x450.jpg")
    # 4:5 crop for phones, centred on the action
    cx = int(np.mean([(b[1] + b[3] / 2) for b in frames[i]]) * 1600)
    left = min(max(0, cx - 360), 1600 - 720)
    save(out.crop((left, 0, left + 720, 900)), f"{name}-720x900.jpg")
# Incident snapshot: crop around the entering person
t_track = entries[0][1]
b = [bb for bb in frames[first] if bb[0] == t_track][0]
img = frame_at("loading-dock", first / fps)
W, H = img.size
cx, cy = (b[1] + b[3] / 2) * W, (b[2] + b[4] / 2) * H
snap = img.crop((int(max(0, cx - 320)), int(max(0, cy - 240)), int(max(0, cx - 320)) + 640, int(max(0, cy - 240)) + 480))
save(snap, "incident-snapshot-640x480.jpg", q=78)
report["hero entry time (s)"] = round(first / fps, 2)

# ---- Capability stills -----------------------------------------------------
fps2, fr2 = load("staff-parking")
img = frame_at("staff-parking", 3 / fps2).resize((1600, 900), Image.LANCZOS)
save(draw(img, fr2[3], scale=1.1), "cap-person-detection-1600x900.jpg")

fps3, fr3 = load("south-entrance")
Z3 = [(0.36, 0.40), (0.78, 0.40), (0.82, 0.98), (0.30, 0.98)]
ins3, _ = replay_rule(fr3, Z3)
i3 = 40
img = frame_at("south-entrance", i3 / fps3).resize((1600, 900), Image.LANCZOS)
n_in = len(ins3[i3])
save(draw(img, fr3[i3], Z3, "Entrance zone", ins3[i3], count=f"In zone now: {n_in}", scale=1.1), "cap-people-counting-1600x900.jpg")

fps4, fr4 = load("east-corridor")
Z4 = [(0.40, 0.25), (0.62, 0.25), (0.66, 0.55), (0.36, 0.55)]
ins4, e4 = replay_rule(fr4, Z4)
i4 = e4[0][0] if e4 else 143
img = frame_at("east-corridor", i4 / fps4).resize((1600, 900), Image.LANCZOS)
save(draw(img, fr4[i4], Z4, "Restricted: records room", ins4[i4], scale=1.1), "cap-restricted-zone-1600x900.jpg")

fps5, fr5 = load("main-lobby")
img = frame_at("main-lobby", 17 / fps5).resize((1600, 900), Image.LANCZOS)
save(draw(img, fr5[17], scale=1.1), "cap-tracking-lobby-1600x900.jpg")

# ---- Hero loop video (30 s, 24 fps) ----------------------------------------
cap = cv2.VideoCapture(os.path.join(SRC, "loading-dock.mp4"))
vfps = cap.get(cv2.CAP_PROP_FPS)
tmp = os.path.join(OUT, "_frames"); os.makedirs(tmp, exist_ok=True)
n = 0
while True:
    ok, f = cap.read()
    if not ok:
        break
    di = min(int(n / vfps * fps), len(frames) - 1)
    img = Image.fromarray(cv2.cvtColor(f, cv2.COLOR_BGR2RGB))
    out = draw(img, frames[di], ZONE, "Restricted: loading bay", ins[di], scale=1.0, show_conf=False)
    out.save(os.path.join(tmp, f"{n:05d}.jpg"), quality=92)
    n += 1
cap.release()
ff = "ffmpeg"
common = [ff, "-y", "-loglevel", "error", "-framerate", str(vfps), "-i", os.path.join(tmp, "%05d.jpg")]
subprocess.run(common + ["-c:v", "libx264", "-crf", "27", "-preset", "slow", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an",
                         os.path.join(OUT, "hero-loop-1280x720.mp4")], check=True)
subprocess.run(common + ["-c:v", "libvpx-vp9", "-crf", "36", "-b:v", "0", "-an", os.path.join(OUT, "hero-loop-1280x720.webm")], check=True)
subprocess.run(common + ["-vf", "crop=576:720:(in_w-576)/2-200:0", "-c:v", "libx264", "-crf", "28", "-preset", "slow", "-pix_fmt", "yuv420p",
                         "-movflags", "+faststart", "-an", os.path.join(OUT, "hero-loop-mobile-576x720.mp4")], check=True)
for fpath in os.listdir(tmp):
    os.remove(os.path.join(tmp, fpath))
os.rmdir(tmp)

report["files"] = sorted((f, os.path.getsize(os.path.join(OUT, f)) // 1024) for f in os.listdir(OUT))
print(json.dumps(report, indent=1))
