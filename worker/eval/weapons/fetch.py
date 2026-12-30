"""Download the evaluation media named in photos.json and videos.json (skips what is there; checks video hashes).

    python fetch.py <media folder>

Standard library only. The media stays outside Git; see README.md for sources and licences."""
import concurrent.futures as cf
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

HERE, M = Path(__file__).parent, Path(sys.argv[1])


def get(url: str, file: Path, last_byte: int | None = None) -> str | None:
    if file.exists() and file.stat().st_size:
        return None
    file.parent.mkdir(parents=True, exist_ok=True)
    try:
        req = urllib.request.Request(url, headers={"Range": f"bytes=0-{last_byte}"} if last_byte else {})
        part = file.with_name(file.name + ".part")
        with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
            while chunk := r.read(1 << 18):
                f.write(chunk)
        part.replace(file)
    except Exception as e:
        return f"{file}: {e}"
    return None


jobs = []
for items in json.load(open(HERE / "photos.json")).values():
    for x in items:
        jobs.append((x["url"], M / x["file"]))
        if "label_url" in x:
            jobs.append((x["label_url"], (M / x["file"]).with_suffix(".txt")))
videos = json.load(open(HERE / "videos.json")) if (HERE / "videos.json").exists() else []
jobs += [(v["url"], M / v["file"], v.get("last_byte")) for v in videos if v.get("url")]
with cf.ThreadPoolExecutor(8) as pool:
    failed = [e for e in pool.map(lambda j: get(*j), jobs) if e]
for v in videos:
    f = M / v["file"]
    if v.get("url") and f.exists() and v.get("sha256") and hashlib.sha256(f.read_bytes()).hexdigest() != v["sha256"]:
        failed.append(f"{f}: SHA-256 differs from videos.json")
print(f"{len(jobs)} files, {len(failed)} failed", *failed[:10], sep="\n")
