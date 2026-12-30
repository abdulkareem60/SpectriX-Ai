"""The final comparison, scored with the committed thresholds.json: python compare.py <media folder> [--pictures]

An alert belongs to the handgun when its centre lies in the marked box (+40 px) at that moment, or within half a second."""
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "weapons"))
from alerts import alerts  # noqa: E402
from score import wilson  # noqa: E402

HERE = Path(__file__).resolve().parent
media = Path(sys.argv[1])
ROOT = media / "fresh" / "uclm"
SMALL, SHORT = 24, 1.0  # use case: longer side in the 1280x720 picture, seconds in view


def poisson_upper(n: int) -> float:
    """One-sided 95% upper bound of a Poisson count."""
    lo, hi = 0.0, 100.0 + 3 * n
    for _ in range(80):
        mid = (lo + hi) / 2
        term = total = math.exp(-mid)
        for i in range(1, n + 1):
            term *= mid / i
            total += term
        lo, hi = (mid, hi) if total > 0.05 else (lo, mid)
    return lo


def marked(clip: str, seconds: float) -> list[tuple[float, list[float]]]:
    """(time, box in the 1280x720 picture) of every labelled frame."""
    d = json.loads((ROOT / clip).with_name("label.json").read_text())
    n = len(d["images"])
    im = {x["id"]: i for i, x in enumerate(sorted(d["images"], key=lambda x: int(x["id"])))}
    w, h = d["images"][0]["width"], d["images"][0]["height"]
    k = min(1280 / w, 720 / h)
    ox, oy = (1280 - w * k) / 2, (720 - h * k) / 2
    out = []
    for a in d["annotations"]:
        x, y, bw, bh = a["bbox"]
        out.append((im[a["image_id"]] * seconds / n, [x * k + ox, y * k + oy, (x + bw) * k + ox, (y + bh) * k + oy]))
    return sorted(out)


def load(model: str, part: str) -> list[dict]:
    f = media / "handgun-boxes" / model / f"{part}.jsonl"
    return [json.loads(line) for line in open(f)] if f.exists() else []


def judge(name: str, model: str, threshold: float) -> dict:
    armed, free, long_guns = defaultdict(list), [], []
    delays, repeats, outside, seen = [], 0, 0, {}
    for r in load(model, "uclm-test"):
        kind, clip = r["id"].split("/")[-3:-1]
        up = alerts(r, threshold)
        if kind == "No_Gun":
            free.append((clip, bool(up)))
        elif kind == "Machine_Gun":
            long_guns.append(bool(up))
        else:
            truth = marked(r["id"], len(r["t"]) / 2)
            if not truth:
                continue
            size = float(np.median([max(b[2] - b[0], b[3] - b[1]) for _, b in truth]))
            if size < SMALL or truth[-1][0] - truth[0][0] < SHORT:
                armed["outside the use case"].append((clip, None))
                continue
            right = []
            for t, _, b in up:
                cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
                if any(abs(s - t) <= 0.5 and g[0] - 40 <= cx <= g[2] + 40 and g[1] - 40 <= cy <= g[3] + 40 for s, g in truth):
                    right.append(t)
                else:
                    outside += 1
            seen[clip] = bool(right)
            armed["all"].append((clip, bool(right)))
            armed[f"camera {clip.split('_')[1]}"].append((clip, bool(right)))
            armed[f"person {clip.split('_')[2]}"].append((clip, bool(right)))
            armed["24-48 px" if size < 48 else "48-80 px" if size < 80 else "80 px and more"].append((clip, bool(right)))
            if right:
                delays.append(max(0.0, right[0] - truth[0][0]))
                repeats += len(right) - 1
    cctv = load(model, "meva-test")
    hours = sum(len(r["t"]) for r in cctv) / 7200
    false = [(r["id"], *a) for r in cctv for a in alerts(r, threshold)]
    hit, n = sum(x for _, x in armed["all"]), len(armed["all"])
    alarm = sum(x for _, x in free)
    print(f"\n== {name} at {threshold:.2f}")
    print(f"  1 handgun clips alerted   {wilson(hit, n)}; missed {n - hit}")
    print("    " + "; ".join(f"{k} {sum(x for _, x in v)}/{len(v)}" for k, v in sorted(armed.items()) if k not in ("all", "outside the use case"))
          + f"; outside the use case, left out: {len(armed['outside the use case'])}")
    if delays:
        print(f"  2 delay                   median {np.median(delays):.1f} s, 90% within {np.percentile(delays, 90):.1f} s")
    print(f"  3 false alerts, CCTV      {len(false)} in {hours:.2f} h = {len(false) / max(hours, 1e-9):.2f}/h, upper bound {poisson_upper(len(false)) / max(hours, 1e-9):.2f}/h; cameras: "
          + (", ".join(f"{c} {k}" for c, k in sorted(defaultdict(int, {c: sum(f[0].split('.')[-2] == c for f in false) for c in {f[0].split('.')[-2] for f in false}}).items())) or "none"))
    print(f"  4 clips without gun       {wilson(alarm, len(free))}")
    print(f"  5 repeated alerts         {repeats} in {n} clips; alerts elsewhere in handgun clips {outside}")
    print(f"    long-gun clips alerted  {sum(long_guns)}/{len(long_guns)}")
    return {"seen": seen, "false": false}


if __name__ == "__main__":
    chosen = json.loads((HERE / "thresholds.json").read_text())
    settings = [("connect-t1, as in production", "connect-t1", 0.60)] + [(m, m, t) for m, t in chosen.items() if (media / "handgun-boxes" / m / "uclm-test.jsonl").exists()]
    results = {name: judge(name, m, t) for name, m, t in settings}
    base = results[settings[0][0]]["seen"]
    print()
    for name, r in list(results.items())[1:]:
        a, b = sum(r["seen"][c] and not base[c] for c in base), sum(base[c] and not r["seen"][c] for c in base)
        p = min(1.0, 2 * sum(math.comb(a + b, i) for i in range(min(a, b) + 1)) / 2 ** (a + b)) if a + b else 1.0
        print(f"{name}: finds {a} clips the baseline misses, misses {b} it finds (sign test p = {p:.2g})")
    (media / "handgun-boxes" / "false-alerts.json").write_text(json.dumps({k: v["false"] for k, v in results.items()}))
