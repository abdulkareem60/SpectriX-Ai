"""Score kept boxes (infer.py) under different settings. No model runs here; every setting sees the same pictures.

    python score.py <media folder> <infer folder> --split tuning --set "now=full:.6" --set "crops=full:.6,p0.8:.7"

A setting is `name=view:confidence[,view:confidence...][;hits=N][;knife=+X][;near]`:
  hits    checks that must see a weapon before it alerts (production: 2)
  knife   added to every confidence for the knife class
  first   for the second look: lowest score in the whole picture that earns one
  looks   for the second look: at most this many boxes a picture, best first
Views are those of infer.py; the second look has z2, z3, z4 (one zoom), zmin, zmean, zmid, zmax (all three together). Its
class is the one the zoomed pictures agree on most.
  near    drop boxes that touch no person (only when people are known)

Photos: a weapon is found when a box of its class overlaps it (IoU >= 0.3); any other box is a false one.
Videos: the kept boxes go through the production rule that turns boxes into alerts (nigah_worker.pipeline), so an alert
here is an alert there. An alert belongs to a marked weapon when its centre is inside the marked area (+40 px)."""
import argparse
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from nigah_worker.detection import WeaponDetection  # noqa: E402
from nigah_worker.pipeline import _WeaponOccurrences  # noqa: E402

WEAK = 0.15
MAX_MISSED_SECONDS = 1.0  # production: 10 checks at about 10 a second
SOHAS = {0: "gun", 2: "knife"}
OPEN_IMAGES = {"Handgun": "gun", "Knife": "knife", "Kitchen knife": "knife", "Dagger": "knife"}


def iou(a, b) -> float:
    i = max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i + 1e-9)


def parse(text: str) -> dict:
    name, rest = text.split("=", 1)
    views, *options = rest.split(";")
    s = {"name": name, "views": [(v.split(":")[0], float(v.split(":")[1])) for v in views.split(",")], "hits": 2, "knife": 0.0, "near": False, "first": 0.15, "looks": 6}
    for o in options:
        k, _, x = o.partition("=")
        s[k] = True if k == "near" else type(s[k])(float(x))
    return s


def touches(box, people, margin=0.25) -> bool:
    for _, x1, y1, x2, y2 in people:
        m = margin * max(x2 - x1, y2 - y1)
        if box[0] < x2 + m and box[2] > x1 - m and box[1] < y2 + m and box[3] > y1 - m:
            return True
    return False


JOIN = {"z2": lambda v: v[0], "z3": lambda v: v[1], "z4": lambda v: v[2], "zmin": min, "zmax": max,
        "zmean": lambda v: sum(v) / 3, "zmid": lambda v: sorted(v)[1]}


def boxes_of(row: dict, view: str, s: dict) -> list[list]:
    if view not in JOIN:
        return row[view]
    out = []
    for b in row["z"][:s["looks"]]:
        if b[1] >= s["first"]:
            gun, knife = (JOIN[view]([look[i] for look in b[6:9]]) for i in (0, 1))
            out.append(["gun" if gun >= knife else "knife", max(gun, knife), *b[2:6]])
    return out


def detections(row: dict, s: dict, weak: float = 0.0) -> list[WeaponDetection]:
    """The views of one picture joined into one list, best box first (same NMS as the detector)."""
    out = []
    for cls in ("gun", "knife"):
        found = [(b[2:], b[1], b[1] - conf - (s["knife"] if cls == "knife" else 0)) for view, conf in s["views"]
                 for b in boxes_of(row, view, s) if b[0] == cls]
        found = [f for f in found if f[2] >= -weak and (not s["near"] or touches(f[0], row["people"]))]
        if not found:
            continue
        # sort by margin over the view's own confidence, so that views with different confidences compare fairly
        keep = cv2.dnn.NMSBoxes([[b[0], b[1], b[2] - b[0], b[3] - b[1]] for b, _, _ in found], [1 + m for _, _, m in found], 0.0, 0.45)
        out += [WeaponDetection(cls, tuple(found[i][0]), found[i][1], found[i][2] < 0) for i in np.asarray(keep, int).reshape(-1)]
    return sorted(out, key=lambda d: d.score, reverse=True)


def wilson(k: int, n: int) -> str:
    if not n:
        return "-"
    z, p = 1.96, k / n
    c, h = p + z * z / 2 / n, z * math.sqrt(p * (1 - p) / n + z * z / 4 / n / n)
    d = 1 + z * z / n
    return f"{k}/{n} = {100 * p:.0f}% ({100 * max(0, (c - h) / d):.0f}-{100 * min(1, (c + h) / d):.0f})"


def truth(x: dict, size, media: Path) -> tuple[list, list]:
    """(weapons that count, other weapon-like objects that count neither way), in picture pixels."""
    w, h = size
    if "label_url" in x:
        rows = [list(map(float, r.split())) for r in (media / x["file"]).with_suffix(".txt").read_text().splitlines() if r.strip()]
        return [(SOHAS[int(c)], ((a - bw / 2) * w, (b - bh / 2) * h, (a + bw / 2) * w, (b + bh / 2) * h)) for c, a, b, bw, bh in rows if int(c) in SOHAS], []
    boxes = [(OPEN_IMAGES.get(n), (a * w, b * h, c * w, d * h)) for n, a, b, c, d in x["boxes"]]
    return [b for b in boxes if b[0]], [b for b in boxes if not b[0]]


def photos(items, rows, settings, media) -> None:
    for s in settings:
        t = defaultdict(lambda: [0, 0])  # (source, class) -> found, all
        right, wrong, harmless = defaultdict(int), defaultdict(int), defaultdict(lambda: [0, 0])
        for x in items:
            row = rows.get(x["id"])
            if row is None:
                continue
            weapons, other = truth(x, row["size"], media)
            found, used = detections(row, s), set()
            source = x["source"]
            for cls, box in weapons:
                j = next((j for j, d in enumerate(found) if j not in used and d.weapon_class == cls and iou(d.box, box) >= 0.3), None)
                t[source, cls][1] += 1
                if j is not None:
                    used.add(j)
                    t[source, cls][0] += 1
            for j, d in enumerate(found):
                if j in used:
                    right[d.weapon_class] += 1
                elif not any(iou(d.box, b) >= 0.3 for c, b in [*weapons, *other] if c in (None, d.weapon_class)):
                    wrong[d.weapon_class] += 1
            if not weapons and not other:
                harmless[source][0] += bool(found)
                harmless[source][1] += 1
        print(f"\n[{s['name']}]")
        for cls in ("gun", "knife"):
            k, n = (sum(v[i] for (_, c), v in t.items() if c == cls) for i in (0, 1))
            print(f"  {cls:5} recall {wilson(k, n):26} precision {wilson(right[cls], right[cls] + wrong[cls])}")
        print("  by source: " + "; ".join(f"{src} {c} {v[0]}/{v[1]}" for (src, c), v in sorted(t.items())))
        print("  harmless photos alerted: " + "; ".join(f"{k} {v[0]}/{v[1]}" for k, v in sorted(harmless.items()))
              + f"; all {wilson(sum(v[0] for v in harmless.values()), sum(v[1] for v in harmless.values()))}")


def area(keys, t):
    ts = [k[0] for k in keys]
    return None if not ts[0] - 0.05 <= t <= ts[-1] + 0.05 else [float(np.interp(t, ts, [k[i] for k in keys])) for i in range(1, 5)]


def videos(clips, folder: Path, settings, verbose: bool) -> None:
    for s in settings:
        total = defaultdict(float)
        lines, delays = [], []
        for v in clips:
            for n in range(len(v.get("parts", []))):
                f = folder / f"{v['id']}-{n}.jsonl"
                if not f.exists():
                    continue
                rows = load(f)
                step = float(np.median(np.diff([r["id"] for r in rows])))
                rule = _WeaponOccurrences(max_missed=max(1, round(MAX_MISSED_SECONDS / step)), min_hits=s["hits"])
                marked = [w for w in v["weapons"] if w["part"] == n]
                scenes = {w["name"] for w in marked if w.get("scene")}  # many weapons marked as one: extra alerts are no duplicates
                ignored = [w for w in v.get("ignore", []) if w["part"] == n]
                hits, false = defaultdict(list), []
                for r in rows:
                    for d, _ in rule.update(detections(r, s, WEAK)):
                        cx, cy = (d.box[0] + d.box[2]) / 2, (d.box[1] + d.box[3]) / 2
                        inside = [w for w in marked if (a := area(w["keys"], r["id"])) and a[0] - 40 <= cx <= a[2] + 40 and a[1] - 40 <= cy <= a[3] + 40
                                  and (d.box[2] - d.box[0]) * (d.box[3] - d.box[1]) <= 6 * (a[2] - a[0]) * (a[3] - a[1])]
                        if inside:
                            hits[inside[0]["name"]].append((r["id"] - inside[0]["keys"][0][0], d.weapon_class == inside[0]["class"]))
                        elif not any((a := area(w["keys"], r["id"])) and a[0] <= cx <= a[2] and a[1] <= cy <= a[3] for w in ignored):
                            false.append((r["id"], d.weapon_class, round(d.score, 2), [round(b) for b in d.box]))
                found = [w["name"] for w in marked if any(ok for _, ok in hits[w["name"]])]
                delays += [next(t for t, ok in hits[name] if ok) for name in found]
                total["weapons"] += len(marked)
                total["found"] += len(found)
                total["duplicates"] += sum(max(0, sum(ok for _, ok in h) - 1) for name, h in hits.items() if name not in scenes)
                total["wrong class"] += sum(not ok for h in hits.values() for _, ok in h)
                total["false"] += len(false)
                minutes = len(rows) * step / 60
                total["minutes"] += minutes
                if not marked:
                    total["harmless minutes"] += minutes
                    total["false, harmless"] += len(false)
                lines.append(f"    {f.stem:18} {minutes * 60:4.0f} s  weapons {len(found)}/{len(marked)}  false {len(false)} {false[:4] if false else ''}"
                             + (f"  missed: {[w['name'] for w in marked if w['name'] not in found]}" if len(found) < len(marked) else ""))
        t = total
        print(f"\n[{s['name']}] weapons alerted {wilson(int(t['found']), int(t['weapons']))}; duplicates {t['duplicates']:.0f}; right place, wrong class {t['wrong class']:.0f}; "
              f"false alerts {t['false']:.0f}, of them {t['false, harmless']:.0f} in {t['harmless minutes']:.1f} weapon-free min "
              f"({t['false, harmless'] / max(t['harmless minutes'], 1e-9):.2f}/min); delay median {np.median(delays) if delays else float('nan'):.1f} s, longest {max(delays, default=float('nan')):.1f} s")
        if verbose:
            print("\n".join(lines))


def load(file: Path) -> list[dict]:
    rows = [json.loads(line) for line in open(file)]
    more = file.with_name(file.stem + ".z.jsonl")
    if more.exists():
        z = {r["id"]: r["z"] for r in map(json.loads, open(more))}
        rows = [{**r, "z": z[r["id"]]} for r in rows if r["id"] in z]
    return rows


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("media", type=Path)
    p.add_argument("boxes", type=Path)
    p.add_argument("--split", choices=("tuning", "final"), default="tuning")
    p.add_argument("--set", action="append", required=True)
    p.add_argument("--only", choices=("photos", "videos"))
    p.add_argument("-v", action="store_true")
    a = p.parse_args()
    settings = [parse(x) for x in a.set]
    f = a.boxes / f"photos-{a.split}.jsonl"
    if a.only != "videos" and f.exists():
        rows = {r["id"]: r for r in load(f)}
        print(f"== photos, {a.split}: {len(rows)}")
        photos(json.load(open(HERE / "photos.json"))[a.split], rows, settings, a.media)
    if a.only != "photos":
        print(f"\n== videos, {a.split}")
        videos([v for v in json.load(open(HERE / "videos.json")) if v["split"] == a.split], a.boxes, settings, a.v)


if __name__ == "__main__":
    main()
