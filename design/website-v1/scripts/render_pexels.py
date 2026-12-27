"""Render website assets from licensed Pexels clips and the stored output of detect_clips.py.

Every box comes from YOLO26s + ByteTrack (detect_clips.py). The restricted-zone rule is replayed offline with the
live defaults (worker/nigah_worker/rules.py, live anchor "center"): min score 0.40, 3 frames to confirm an entry,
5 frames to confirm an exit. Zones are drawn for demonstration. Colours follow the website design: cyan = person,
amber = zone, red = person confirmed inside the zone.

usage: python render_pexels.py <source-footage dir> <frontend/public/marketing dir>
"""
import json
import os
import subprocess
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
TMP = os.path.join(SRC, "render-tmp")
os.makedirs(TMP, exist_ok=True)

CYAN, AMBER, RED, INK, WHITE = (101, 217, 232), (241, 196, 111), (255, 107, 107), (11, 16, 23), (248, 249, 247)
F_SEMI, F_REG = "C:/Windows/Fonts/seguisb.ttf", "C:/Windows/Fonts/segoeui.ttf"


def font(px, semi=True):
    return ImageFont.truetype(F_SEMI if semi else F_REG, px)


def load(stem):
    with open(os.path.join(SRC, "detections", stem + ".json")) as f:
        return json.load(f)


def replay(frames, poly, min_score=0.40, confirm=3, exit_n=5):
    """Per frame: set of track ids confirmed inside; and the first frame each track's entry was confirmed."""
    p = np.array(poly, np.float32)
    state, run_in, run_out, out, entries = {}, {}, {}, [], {}
    for i, boxes in enumerate(frames):
        for t, x, y, w, h, c in boxes:
            if c < min_score:
                continue
            ins = cv2.pointPolygonTest(p, (x + w / 2, y + h / 2), False) >= 0
            if ins:
                run_in[t] = run_in.get(t, 0) + 1
                run_out[t] = 0
                if not state.get(t) and run_in[t] >= confirm:
                    state[t] = True
                    entries.setdefault(t, i)
            else:
                run_out[t] = run_out.get(t, 0) + 1
                run_in[t] = 0
                if state.get(t) and run_out[t] >= exit_n:
                    state[t] = False
        out.append({t for t, v in state.items() if v})
    return out, entries


def read_frame(stem, i):
    cap = cv2.VideoCapture(os.path.join(SRC, stem + ".mp4"))
    cap.set(cv2.CAP_PROP_POS_FRAMES, i)
    ok, f = cap.read()
    cap.release()
    return Image.fromarray(cv2.cvtColor(f, cv2.COLOR_BGR2RGB))


def corners(d, x0, y0, x1, y1, col, wd):
    L = max(10, min(x1 - x0, y1 - y0) * 0.22)
    for (ax, ay, bx, by) in [(x0, y0, x0 + L, y0), (x0, y0, x0, y0 + L), (x1, y0, x1 - L, y0), (x1, y0, x1, y0 + L),
                             (x0, y1, x0 + L, y1), (x0, y1, x0, y1 - L), (x1, y1, x1 - L, y1), (x1, y1, x1, y1 - L)]:
        d.line([(ax, ay), (bx, by)], fill=col, width=wd)


def annotate(img, boxes, poly=None, inside=frozenset(), scale=1.0, label_ids=True, zone_name=None, zone_hot=False):
    """Draw zone and boxes on a copy of img (coordinates of the 1920x1080 source, scaled by `scale`)."""
    img = img.convert("RGBA")
    over = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(over)
    s = scale
    if poly:
        pts = [(x * s, y * s) for x, y in poly]
        col = RED if zone_hot else AMBER
        d.polygon(pts, fill=col + (46,))
        d.line(pts + [pts[0]], fill=col + (235,), width=max(2, int(3 * s * 1.5)))
        if zone_name:
            f = font(int(26 * s * 1.5))
            # just inside the zone's first (top-left) corner, away from where people walk in
            tx, ty = pts[0][0] + 24 * s * 1.5, pts[0][1] + 18 * s * 1.5
            bb = d.textbbox((0, 0), zone_name, font=f)
            d.rounded_rectangle([tx - 8, ty - 6, tx + bb[2] + 8, ty + bb[3] + 8], 6, fill=INK + (200,))
            d.text((tx, ty), zone_name, font=f, fill=col + (255,))
    wd = max(2, int(3 * s * 1.5))
    f = font(int(20 * s * 1.5))
    for t, x, y, w, h, c in boxes:
        if c < 0.40:
            continue
        hot = t in inside
        col = RED if hot else CYAN
        x0, y0, x1, y1 = x * s, y * s, (x + w) * s, (y + h) * s
        d.rectangle([x0, y0, x1, y1], outline=col + (120,), width=1)
        corners(d, x0, y0, x1, y1, col + (255,), wd)
        if label_ids:
            tag = f"In zone · #{t}" if hot else f"Person #{t} · {c:.2f}"
            bb = d.textbbox((0, 0), tag, font=f)
            ty = y0 - bb[3] - 10 if y0 - bb[3] - 10 > 0 else y1 + 4
            d.rectangle([x0, ty, x0 + bb[2] + 12, ty + bb[3] + 8], fill=col + (255,))
            d.text((x0 + 6, ty + 2), tag, font=f, fill=INK + (255,))
    return Image.alpha_composite(img, over).convert("RGB")


def encode(frames_dir, fps, out, args):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(fps), "-i", os.path.join(frames_dir, "%04d.jpg")] + args + [out], check=True)


# ---------------------------------------------------------------- hero: 4280746, forklift aisle zone
HERO = "pexels-4280746-1080"
HERO_ZONE = [(1060, 700), (1640, 600), (1920, 860), (1920, 1080), (1180, 1080)]
d = load(HERO)
inside, entries = replay(d["frames"], HERO_ZONE)
print("hero entries (frame: track):", {v: k for k, v in entries.items()}, "of", len(d["frames"]))

hero_dir = os.path.join(TMP, "hero")
os.makedirs(hero_dir, exist_ok=True)
cap = cv2.VideoCapture(os.path.join(SRC, HERO + ".mp4"))
W, H = 1280, 720
s = W / 1920
n = len(d["frames"])
fade = 12
for i in range(n):
    ok, fr = cap.read()
    if not ok:
        break
    img = Image.fromarray(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB)).resize((W, H), Image.LANCZOS)
    img = annotate(img, d["frames"][i], HERO_ZONE, inside[i], scale=s, zone_name="Forklift aisle", zone_hot=bool(inside[i]))
    k = min(i, n - 1 - i)
    if k < fade:  # fade through ink so the loop restarts cleanly
        img = Image.blend(Image.new("RGB", img.size, INK), img, k / fade)
    img.save(os.path.join(hero_dir, f"{i:04d}.jpg"), quality=92)
cap.release()
fps = d["fps"]
encode(hero_dir, fps, os.path.join(OUT, "hero-1280.mp4"), ["-c:v", "libx264", "-preset", "slow", "-crf", "27", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an"])
encode(hero_dir, fps, os.path.join(OUT, "hero-1280.webm"), ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "38", "-row-mt", "1", "-an"])

first_entry = min(entries.values()) if entries else n // 2
poster_i = min(n - fade - 1, max(entries.values()) + 8)  # every entry confirmed: two people red
Image.open(os.path.join(hero_dir, f"{poster_i:04d}.jpg")).save(os.path.join(OUT, "hero-poster.jpg"), quality=82, optimize=True, progressive=True)

full = read_frame(HERO, poster_i)
rule = annotate(full, d["frames"][poster_i], HERO_ZONE, inside[poster_i], scale=1.0, zone_name="Forklift aisle", zone_hot=True)
rule.resize((1200, 675), Image.LANCZOS).save(os.path.join(OUT, "rule-frame.jpg"), quality=82, optimize=True, progressive=True)
rule.resize((1200, 675), Image.LANCZOS).save(os.path.join(OUT, "cap-zone.jpg"), quality=80, optimize=True, progressive=True)

# Open Graph card: entry frame with a caption bar.
og = rule.resize((1200, 675), Image.LANCZOS).crop((0, 22, 1200, 652))
dr = ImageDraw.Draw(og)
dr.rectangle([0, 520, 1200, 630], fill=INK)
dr.text((40, 534), "Know when someone enters an area they shouldn't.", font=font(36), fill=WHITE)
dr.text((40, 584), "SpectriX AI · real detector output on licensed footage", font=font(22, False), fill=(169, 180, 194))
og.save(os.path.join(OUT, "..", "..", "app", "(marketing)", "opengraph-image.jpg"), quality=82, optimize=True)

# ---------------------------------------------------------------- tracking still: 4281236
TR = "pexels-4281236-1080"
d2 = load(TR)
i2 = 63  # checked by eye: three people, three boxes, no false positive
img = annotate(read_frame(TR, i2), d2["frames"][i2], scale=1.0)
img.resize((1200, 675), Image.LANCZOS).save(os.path.join(OUT, "cap-tracking.jpg"), quality=80, optimize=True, progressive=True)
print("tracking still frame", i2, "people", len(d2["frames"][i2]))

# ---------------------------------------------------------------- people count still: 4281237
CT = "pexels-4281237-1080"
d3 = load(CT)
i3 = 55  # checked by eye: three people, three boxes (frame 33 has a duplicate box)
boxes3 = [b for b in d3["frames"][i3] if b[5] >= 0.4]
img = annotate(read_frame(CT, i3), boxes3, scale=1.0)
dr = ImageDraw.Draw(img)
txt = f"People in view: {len(boxes3)}"
f = font(44)
bb = dr.textbbox((0, 0), txt, font=f)
dr.rounded_rectangle([40, 40, 40 + bb[2] + 40, 40 + bb[3] + 32], 12, fill=INK)
dr.text((60, 52), txt, font=f, fill=CYAN)
img.resize((1200, 675), Image.LANCZOS).save(os.path.join(OUT, "cap-count.jpg"), quality=80, optimize=True, progressive=True)
print("count still frame", i3, "people", len(boxes3))

# ---------------------------------------------------------------- console tiles (Platform), small
tiles = [(HERO, poster_i, HERO_ZONE, inside[poster_i]), (TR, i2, None, set()), (CT, i3, None, set())]
if os.path.exists(os.path.join(SRC, "detections", "pexels-6046361-1080.json")):
    d4 = load("pexels-6046361-1080")
    i4 = 325  # factory floor, workers detected at distance
    tiles.append(("pexels-6046361-1080", i4, None, set()))
for k, (stem, i, zone, ins) in enumerate(tiles, 1):
    dd = load(stem)
    img = annotate(read_frame(stem, i), dd["frames"][i], zone, ins, scale=1.0, label_ids=False, zone_hot=bool(ins))
    img.resize((640, 360), Image.LANCZOS).save(os.path.join(OUT, f"tile-{k}.jpg"), quality=76, optimize=True, progressive=True)
print("done")

# ---------------------------------------------------------------- phone crop of the hero (576x720, 4:5), same frames
encode(hero_dir, fps, os.path.join(OUT, "hero-mobile.mp4"), ["-vf", "crop=576:720:560:0", "-c:v", "libx264", "-preset", "slow", "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an"])
Image.open(os.path.join(hero_dir, f"{poster_i:04d}.jpg")).crop((560, 0, 1136, 720)).save(os.path.join(OUT, "hero-poster-mobile.jpg"), quality=80, optimize=True, progressive=True)
print("mobile crop done")
