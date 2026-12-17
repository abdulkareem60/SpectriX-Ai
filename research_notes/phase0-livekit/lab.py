"""Phase 0 lab on Modal: python -m modal run lab.py --plan smoke. Nothing stays deployed; the container stops at the end."""
import json, time
from pathlib import Path
import modal

HERE = Path(__file__).parent; SRC = Path("C:/Users/USER/source/spectrix-staging/worker"); OLD = Path("C:/Users/USER/source/nigahsense/worker")
OUT = Path("H:/spectrix-phase0/results"); BASE = HERE.parent / "Smooth live tracking and alerts/bundle/spectrix-bench/caches"
image = (
    modal.Image.debian_slim(python_version="3.14")
    .apt_install("libgl1", "libglib2.0-0", "libxcb1", "libsm6", "libxext6", "curl", "ffmpeg")
    .pip_install("torch==2.15.0", "torchvision==0.29.2", "ultralytics==8.4.210", "opencv-python==5.0.0.93", "numpy==2.5.4", "lap==0.5.14")
    .pip_install("livekit==1.3.0", "livekit-api==2.0.1", "httpx==0.28.1", "pydantic==2.14.3", "pydantic-settings==2.16.2", "psutil")
    .run_commands("curl -fsSL https://github.com/livekit/livekit/releases/download/v1.14.0/livekit_1.14.0_linux_amd64.tar.gz | tar xz -C /usr/local/bin livekit-server")
    .pip_install("playwright").run_commands("PLAYWRIGHT_BROWSERS_PATH=/pw playwright install --with-deps chromium")
    .env({"PLAYWRIGHT_BROWSERS_PATH": "/pw", "YOLO_OFFLINE": "true", "YOLO_CONFIG_DIR": "/tmp", "PYTHONPATH": "/lab"})
)
if modal.is_local():
    image = (image.add_local_file(OLD / "models/yolo26s.pt", "/models/model.pt")
        .add_local_dir(SRC / "nigah_worker", "/lab/nigah_worker", ignore=["__pycache__"]).add_local_dir(SRC / "config", "/lab/config").add_local_dir(SRC / "eval/ground_truth", "/lab/truth")
        .add_local_file(OLD / "samples/vtest.avi", "/lab/samples/vtest.avi").add_local_file(OLD / "samples/PETS09-S2L2-raw.webm", "/lab/samples/PETS09-S2L2-raw.webm")
        .add_local_file(BASE / "vtest__yolo26s__640.npz", "/lab/base/vtest.npz").add_local_file(BASE / "PETS09-S2L2-raw__yolo26s__640.npz", "/lab/base/pets.npz")
        .add_local_dir(SRC.parent / "frontend/public/footage", "/lab/footage", ignore=["*.jpg", "*.webp", "*.png"]))
    image = image.add_local_dir("H:/spectrix-phase0/web/dist", "/lab/dist")
    for f in ("cloud_worker.py", "lab_tests.py", "browser_tests.py", "bot.py", "session.py"): image = image.add_local_file(HERE / f, f"/lab/{f}")
app = modal.App("spectrix-phase0-lab", image=image)


@app.function(gpu="T4", cpu=12.0, memory=12288, timeout=1500, max_containers=1, scaledown_window=2)
def gpu_lab(plan: list[dict]) -> list[dict]:
    import asyncio
    import lab_tests
    return asyncio.run(lab_tests.main(plan))


@app.function(gpu="T4", cpu=12.0, memory=12288, timeout=1500, max_containers=1, scaledown_window=2)
def browser_lab(plan: list[dict]) -> list:
    import asyncio
    import browser_tests
    return asyncio.run(browser_tests.main(plan))


F = lambda n: f"/lab/footage/{n}.mp4"
FOUR = ["main-lobby", "loading-dock", "east-corridor", "south-entrance"]
both = lambda k: [("vtest", "vtest", k, 0), ("pets", "pets09-s2l2", k, 0)]
BROWSER = {
    "browser-smoke": [dict(name="smoke", clip="vtest", seconds=25)],
    "loop": [dict(name="loop", clip="vtest", seconds=24, limit=100)],
    "full": [dict(name="full", clip="vtest", simulcast=True, adaptive=True)],
    "browser": [dict(name="two-sizes", clip="vtest", simulcast=True, adaptive=True), dict(name="pets", clip="pets09-s2l2"), dict(name="fifteen", clip="vtest", simulcast=True, adaptive=True, max_fps=15.0)],
}
PLANS = {
    "smoke": [dict(name="smoke", cams=[("vtest", "vtest", 1500, 0)])],
    "lifecycle": [dict(name="lifecycle")],
    "soak4": [dict(name="soak4", viewers=2, cams=[(f"c{i}", F(FOUR[i]), 1700, 600) for i in range(4)])],
    "accuracy": [dict(name=f"acc{k}", cams=both(k)) for k in (1500, 500, 250)],
    "capacity": [dict(name=f"cap{n}", cams=[(f"c{i}", F(FOUR[i]), 1700, 45) for i in range(n)]) for n in (1, 2, 4)]
              + [dict(name="cap4-viewers", viewers=3, max_fps=15.0, cams=[(f"c{i}", F(FOUR[i]), 1700, 45) for i in range(2)] + both(1500))],
}


@app.local_entrypoint()
def main(plan: str = "smoke"):
    t = time.time()
    if plan in BROWSER:
        res = []
        for r, png in browser_lab.remote(BROWSER[plan]):
            res.append(r)
            if png: (OUT / f"{plan}-{r['name']}.png").write_bytes(png)
    else:
        res = gpu_lab.remote(PLANS[plan])
    p = OUT / f"{plan}-{time.strftime('%m%d-%H%M')}.json"; p.write_text(json.dumps(res, indent=1)); print("saved", p, f"{time.time() - t:.0f} s")
