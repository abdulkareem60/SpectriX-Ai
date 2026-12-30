"""Downloads the clips of meva.json (about 5 GB), resumable: python fetch_meva.py <media folder> [development|test]"""
import json
import subprocess
import sys
from pathlib import Path

out = Path(sys.argv[1]) / "meva"
out.mkdir(parents=True, exist_ok=True)
for c in json.loads((Path(__file__).parent / "meva.json").read_text()):
    f = out / c["url"].rsplit("/", 1)[1]
    if c["split"] in sys.argv[2:] or len(sys.argv) == 2:
        if not f.exists():
            subprocess.run(["curl", "-sfL", "-C", "-", "--retry", "20", "--retry-all-errors", "-o", f"{f}.part", c["url"]], check=True)
            Path(f"{f}.part").rename(f)
        print(f.name, f.stat().st_size, flush=True)
