"""Draws the MEVA clips (CC BY 4.0, mevadata.org) from the public file list, with a fixed seed. Writes meva.json.

    python pick_meva.py"""
import json
import random
import re
import urllib.parse
import urllib.request
from pathlib import Path

URL = "https://mevadata-public-01.s3.amazonaws.com/"
DAYS = ("2018-03-05", "2018-03-07", "2018-03-09", "2018-03-11", "2018-03-12", "2018-03-13", "2018-03-15")
USED = ("G329", "G506", "G331", "G330", "G299", "G508", "G341")  # in ../weapons: development only
NEW = ("G326", "G301", "G328", "G336", "G339", "G340", "G420", "G421", "G424", "G505")  # never used before: test

files: dict[str, list] = {}
for day in DAYS:
    token = ""
    while True:
        q = {"list-type": "2", "prefix": f"drops-123-r13/{day}/", **({"continuation-token": token} if token else {})}
        text = urllib.request.urlopen(f"{URL}?{urllib.parse.urlencode(q)}", timeout=60).read().decode()
        for key, size in re.findall(r"<Key>([^<]*)</Key>.*?<Size>(\d+)", text, re.S):
            m = re.search(r"/\d{4}-\d\d-\d\d\.(\d\d)-\d\d-\d\d\.[\d-]+\.[a-z]+\.(G\d+)\.", key)
            if m and 9 <= int(m[1]) <= 17 and 30e6 < int(size) < 260e6:  # daytime, a whole clip
                files.setdefault(m[2], []).append(key)
        found = re.search(r"<NextContinuationToken>([^<]*)", text)
        if not found:
            break
        token = found[1]
rng = random.Random(20261230)
out = []
for split, cameras, n in (("development", USED, 1), ("test", NEW, 4)):
    for camera in cameras:
        out += [{"split": split, "camera": camera, "url": URL + key} for key in sorted(rng.sample(sorted(files[camera]), n))]
(Path(__file__).parent / "meva.json").write_text(json.dumps(out, indent=1) + "\n")
print(len(out), "clips")
