"""Chooses one threshold per model on the development data only (CRITERIA.md, rule 3) and shows the numbers behind it.

    python choose.py <media folder> [--write]     # --write saves thresholds.json"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "weapons"))
from alerts import alerts  # noqa: E402
from score import area, iou, truth  # noqa: E402

HERE = Path(__file__).resolve().parent
media = Path(sys.argv[1])
PHOTOS = {f"{s}/{x['id']}": x for s, xs in json.loads((HERE.parent / "weapons/photos.json").read_text()).items() for x in xs}
CLIPS = {f"{v['id']}-{n}": (v, n) for v in json.loads((HERE.parent / "weapons/videos.json").read_text()) for n in range(len(v["parts"]))}


def load(model: str, part: str) -> list[dict]:
    f = media / "handgun-boxes" / model / f"{part}.jsonl"
    return [json.loads(line) for line in open(f)] if f.exists() else []


chosen = {}
only = sys.argv[sys.argv.index("--model") + 1] if "--model" in sys.argv else None
for folder in sorted((media / "handgun-boxes").iterdir()):
    model = folder.name
    if only not in (None, model):
        continue
    photos, clips, cctv = (load(model, p) for p in ("photos", "clips", "meva-development"))
    free = [r for r in cctv + [r for r in clips if not CLIPS[r["id"]][0]["weapons"]]]
    armed = [r for r in clips if CLIPS[r["id"]][0]["weapons"]]
    hours = sum(len(r["t"]) for r in free) / 2 / 3600
    print(f"\n== {model}: {len(photos)} photos, {len(armed)} clips with guns, {hours:.2f} h without", flush=True)
    facts = {r["id"]: truth(PHOTOS[r["id"]], r["size"], media) for r in photos}
    table = []
    for step in range(1, 20):
        t = step * 0.05
        false = sum(len(alerts(r, t)) for r in free)
        harmless, bad, guns, found = 0, 0, 0, 0
        for r in photos:
            weapons, other = facts[r["id"]]
            boxes = [b[1:] for b in r["guns"][0] if b[0] >= t]
            if not weapons and not other:
                harmless, bad = harmless + 1, bad + bool(boxes)
            for c, box in weapons:
                if c == "gun":
                    guns, found = guns + 1, found + any(iou(b, box) >= 0.3 for b in boxes)
        hit = total = 0
        for r in armed:
            v, n = CLIPS[r["id"]]
            up = alerts(r, t)
            for w in (w for w in v["weapons"] if w["part"] == n):
                total += 1
                hit += any((a := area(w["keys"], s)) and a[0] - 40 <= (b[0] + b[2]) / 2 <= a[2] + 40 and a[1] - 40 <= (b[1] + b[3]) / 2 <= a[3] + 40 for s, _, b in up)
        table.append((t, false, bad / max(harmless, 1), found / max(guns, 1), hit, total))
    ok = [x for x in table if x[1] <= 1 and x[2] <= 0.05]
    best = min(ok) if ok else min(table, key=lambda x: (x[1], x[2], x[0]))
    for x in table:
        if x is best or round(x[0] * 20) % 2 == 0:
            print(f"  {'->' if x is best else '  '} {x[0]:.2f}  false alerts {x[1]:3}  harmless photos {100 * x[2]:4.1f}%  handguns in photos {100 * x[3]:3.0f}%  in clips {x[4]}/{x[5]}")
    chosen[model] = round(best[0], 2)
print(chosen)
if "--write" in sys.argv:
    (HERE / "thresholds.json").write_text(json.dumps(chosen, indent=1) + "\n")
