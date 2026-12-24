"""Lab check of the staging live worker on Modal, with nothing outside the container:
LiveKit server + a recorded test camera + the real GPU worker + a copy of the staging API (memory storage).

    sh live/run.sh run live/lab_api.py

It saves a zone through the API's normal endpoint, plays vtest.avi as dashboard camera `cam-staging`, and then reads
back from the API what an operator would see: incidents, snapshots and the preview. Uses Modal credit (a few cents).
LAB_SAMPLES: folder with vtest.avi (see worker/README.md). SPECTRIX_YOLO_WEIGHTS: the .pt file.
"""
import json, os
from pathlib import Path
import modal

HERE = Path(__file__).parent; ROOT = HERE.parent
WEIGHTS = Path(os.environ.get("SPECTRIX_YOLO_WEIGHTS", ROOT / "worker/models/yolo26s.pt"))
SAMPLES = Path(os.environ.get("LAB_SAMPLES", ROOT / "worker/samples"))
image = (
    modal.Image.debian_slim(python_version="3.14")
    .apt_install("libgl1", "libglib2.0-0", "libxcb1", "libsm6", "libxext6", "curl")
    .pip_install("torch==2.15.0", "torchvision==0.29.2", "ultralytics==8.4.210", "opencv-python==5.0.0.93", "numpy==2.5.4", "lap==0.5.14")
    .pip_install("livekit==1.3.0", "livekit-api==2.0.1", "httpx==0.28.1", "pydantic==2.14.3", "pydantic-settings==2.16.2", "uvicorn")
    .pip_install_from_requirements(str(ROOT / "backend/requirements.txt"))
    .run_commands("curl -fsSL https://github.com/livekit/livekit/releases/download/v1.14.0/livekit_1.14.0_linux_amd64.tar.gz | tar xz -C /usr/local/bin livekit-server")
    .env({"YOLO_OFFLINE": "true", "YOLO_CONFIG_DIR": "/tmp", "PYTHONPATH": "/lab:/lab/backend"})
)
if modal.is_local():
    image = (image.add_local_file(WEIGHTS, "/models/model.pt").add_local_file(SAMPLES / "vtest.avi", "/lab/samples/vtest.avi")
             .add_local_dir(ROOT / "worker/nigah_worker", "/lab/nigah_worker", ignore=["__pycache__"]).add_local_dir(ROOT / "worker/config", "/lab/config")
             .add_local_dir(ROOT / "worker/eval/ground_truth", "/lab/truth").add_local_dir(ROOT / "backend/app", "/lab/backend/app", ignore=["__pycache__"])
             .add_local_file(ROOT / "research_notes/phase0-livekit/bot.py", "/lab/bot.py"))
    for f in ("cloud_worker.py", "session.py", "lab_api_tests.py"): image = image.add_local_file(HERE / f, f"/lab/{f}")
app = modal.App("spectrix-live-lab", image=image)


@app.function(gpu="T4", cpu=8.0, memory=12288, timeout=900, max_containers=1, scaledown_window=2)
def lab() -> dict:
    import asyncio
    import lab_api_tests
    return asyncio.run(lab_api_tests.main())


@app.local_entrypoint()
def main():
    print("RESULT", json.dumps(lab.remote(), indent=1))
