"""Choose the evaluation photos once and write photos.json. Seeded, so it gives the same list again.

    python select_photos.py <media folder>

Needs in the media folder: oi/test-bbox.csv and oi/validation-bbox.csv (Open Images V7 annotations), oi/classes.csv,
sohas/tree.json (GitHub's recursive tree of ari-dasci/OD-WeaponDetection). The addresses are in README.md.

Split rule: whole sources or recording sessions, never single pictures.
  tuning: Open Images *test* photos (the 250 already used on 2026-12-30), SOHAS camera photos (*.JPG, DSC_*)
  final:  Open Images *validation* photos, SOHAS fixed-camera sessions (knife walk in changing light, img*, *_z*)
SOHAS also holds stock photos and YouTube frames. Their rights are unclear, so only the pictures the authors staged
themselves are used."""
import csv, json, random, re, sys
from pathlib import Path

M = Path(sys.argv[1])
CLASSES = {r[1]: r[0] for r in csv.reader(open(M / "oi/classes.csv", encoding="utf8"))}
NAMES = {v: k for k, v in CLASSES.items()}
GUN, KNIFE = ["Handgun"], ["Knife", "Kitchen knife", "Dagger"]
LOOKALIKE = ["Drill (Tool)", "Baseball bat", "Tennis racket", "Remote control", "Mobile phone", "Helmet", "Hat", "Umbrella",
             "Camera", "Hair dryer", "Flashlight", "Screwdriver"]
WEAPON = {CLASSES[x] for x in [*GUN, *KNIFE, "Sword", "Rifle", "Shotgun", "Weapon", "Missile", "Bomb", "Axe", "Chainsaw", "Scissors"]
          if x in CLASSES}


def open_images(part: str, seed: int, n: int, each: int) -> list[dict]:
    by: dict[str, list] = {}
    for r in csv.DictReader(open(M / f"oi/{part}-bbox.csv")):
        by.setdefault(r["ImageID"], []).append((r["LabelName"], *(float(r[k]) for k in ("XMin", "YMin", "XMax", "YMax")), r["IsDepiction"]))
    random.seed(seed)
    chosen: dict[str, str] = {}

    def choose(labels, count, harmless=False):
        wanted = {CLASSES[x] for x in labels if x in CLASSES}
        ids = sorted(i for i, b in by.items() if any(x[0] in wanted and x[5] != "1" for x in b)
                     and not (harmless and any(x[0] in WEAPON for x in b)) and i not in chosen)
        random.shuffle(ids)
        return ids[:count]

    for x in choose(GUN, n): chosen[x] = "gun"
    for x in choose(KNIFE, n): chosen[x] = "knife"
    for name in LOOKALIKE:
        for x in choose([name], each, True): chosen[x] = f"lookalike:{name}"
    return [{"id": i, "file": f"oi/{part}/{i}.jpg", "url": f"https://open-images-dataset.s3.amazonaws.com/{part}/{i}.jpg",
             "source": f"Open Images V7 {part}", "licence": "CC BY 2.0", "group": g,
             "boxes": [[NAMES[b[0]], *b[1:5]] for b in by[i] if b[0] in WEAPON]} for i, g in chosen.items()]


def sohas() -> list[tuple[str, dict]]:
    base = "Weapons and similar handled objects/Sohas_weapon-Detection-YOLOv5/obj_train_data"
    out = []
    for path in sorted(x["path"] for x in json.load(open(M / "sohas/tree.json", encoding="utf8"))["tree"]):
        m = re.match(re.escape(base) + r"/images/(train|test)/([^/]+)\.(jpg|JPG)$", path)
        if not m:
            continue
        name, ext = m[2], m[3]
        if ext == "JPG" or name.startswith("DSC_"): split, session = "tuning", "camera photos"
        elif re.match(r"[AHLM]B[bms]frame", name): split, session = "final", "knife walk, light " + name[0]
        elif re.match(r"(pistola|smartphone)_z\d", name): split, session = "final", "dark figure, bright wall"
        elif re.match(r"img\d", name): split, session = "final", "plain office wall"
        else: continue
        url = "https://raw.githubusercontent.com/ari-dasci/OD-WeaponDetection/master/"
        q = lambda p: url + p.replace(" ", "%20").replace("(", "%28").replace(")", "%29")
        out.append((split, {"id": name, "file": f"sohas/{name}.jpg", "url": q(path),
                            "label_url": q(f"{base}/labels/{m[1]}/{name}.txt"), "source": "SOHAS: " + session, "licence": "CC BY-SA 4.0"}))
    return out


sets = {"tuning": open_images("test", 7, 70, 12), "final": open_images("validation", 11, 70, 12)}
for split, item in sohas():
    sets[split].append(item)
json.dump(sets, open(Path(__file__).with_name("photos.json"), "w"), indent=0)
for k, v in sets.items():
    count: dict[str, int] = {}
    for x in v:
        g = x["source"] + " " + x.get("group", "").split(":")[0]
        count[g] = count.get(g, 0) + 1
    print(k, len(v), count)
