"""Phase 0 trial service on Modal: the page, join passes, Start/Stop, and one GPU worker for the whole team.

Deploy: sh run.sh deploy app.py      Remove: sh run.sh app stop spectrix-phase0
Needs the Modal secret `custom-secret`: LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, TEAM_CODE.
"""
import re, time
from pathlib import Path
import modal

HERE = Path(__file__).parent; SRC = Path("C:/Users/USER/source/spectrix-staging/worker"); OLD = Path("C:/Users/USER/source/nigahsense/worker")
ROOM, REGIONS = "team", ["ap", "me"]
gpu_image = (
    modal.Image.debian_slim(python_version="3.14")
    .apt_install("libgl1", "libglib2.0-0", "libxcb1", "libsm6", "libxext6")
    .pip_install("torch==2.15.0", "torchvision==0.29.2", "ultralytics==8.4.210", "opencv-python==5.0.0.93", "numpy==2.5.4", "lap==0.5.14")
    .pip_install("livekit==1.3.0", "livekit-api==2.0.1", "httpx==0.28.1", "pydantic==2.14.3", "pydantic-settings==2.16.2")
    .env({"YOLO_OFFLINE": "true", "YOLO_CONFIG_DIR": "/tmp", "PYTHONPATH": "/p0"})
)
web_image = modal.Image.debian_slim(python_version="3.14").pip_install("fastapi", "livekit-api==2.0.1").env({"PYTHONPATH": "/p0"})
if modal.is_local():
    gpu_image = (gpu_image.add_local_file(OLD / "models/yolo26s.pt", "/models/model.pt").add_local_dir(SRC / "nigah_worker", "/p0/nigah_worker", ignore=["__pycache__"])
                 .add_local_dir(SRC / "config/trackers", "/p0/trackers").add_local_file(HERE / "cloud_worker.py", "/p0/cloud_worker.py").add_local_file(HERE / "session.py", "/p0/session.py"))
    web_image = web_image.add_local_dir("H:/spectrix-phase0/web/dist", "/p0/dist").add_local_file(HERE / "session.py", "/p0/session.py")
app = modal.App("spectrix-phase0", secrets=[modal.Secret.from_name("custom-secret")])
store = modal.Dict.from_name("spectrix-phase0", create_if_missing=True)


def make_token(who: str, publish: bool, data: bool = False) -> str:
    import session
    return session.make_token(who, ROOM, publish, data)


@app.function(image=gpu_image, gpu="T4", cpu=4.0, memory=6144, region=REGIONS, min_containers=0, max_containers=1, scaledown_window=2,
              timeout=3900, startup_timeout=300, retries=0)
def monitor(s: dict) -> dict:
    import asyncio, os
    from collections import Counter
    import numpy as np, session
    from cloud_worker import RoomWorker, SharedDetector
    from nigah_worker.zones import Zone
    up = time.time()
    if (store.get("session") or {}).get("id") != s["id"] or time.time() > s["until"]: return {"skipped": True}  # cancelled while starting, or restarted too late
    det = SharedDetector("/models/model.pt")
    # trial zone: the right side of every picture; a laptop camera rarely sees feet, so the middle of the person counts
    zone = [Zone("zone-trial", "Trial zone (right side)", ((.62, .05), (.98, .05), (.98, .98), (.62, .98)))]

    async def go():
        w = RoomWorker(det, "/p0/trackers/bytetrack-nigah.yaml", (.40, 3, 5, 5.0, 30.0, "center"), lambda _c: list(zone), float(os.environ.get("MAX_FPS", 30)))
        await w.connect(os.environ["LIVEKIT_URL"], make_token("monitor", False, True)); ready = time.time()
        reason = await session.serve(store, s, w)
        p = lambda v: [round(float(np.percentile(v, q)) * 1000) for q in (50, 95, 100)] if len(v) else None
        cams = {}
        for c in w.cameras.values():
            t = np.array(c.times) if c.times else np.zeros((0, 3))
            cams[c.id] = {"size": c.size, "received": c.received, "analysed": c.analysed, "unlabelled": c.unlabelled, "failures": c.failures, "error": c.error, "worker_ms": p(t[:, 2] - t[:, 1]),
                          "gap_ms": p(np.diff(t[:, 2])), "gaps_over_1s": int((np.diff(t[:, 2]) > 1).sum()), "seconds": round(t[-1][2] - t[0][2], 1) if len(t) else 0}
        res = {"session": s, "reason": reason, "container_started": up, "ready": ready, "ended": time.time(), "region": os.environ.get("MODAL_REGION"), "gpu_ms": p(np.array(det.infer_ms) / 1000),
               "batches": dict(Counter(map(str, det.batches))), "cameras": cams, "alerts": w.alerts, "entries": w.entries, "send_errors": w.send_errors}
        await w.close(); store[f"run-{s['id']}"] = res
        return {"reason": reason}
    try: return asyncio.run(go())
    except Exception as e:  # noqa: BLE001 - tell the page why, then release the GPU
        print("session failed:", type(e).__name__, flush=True)
        store["last"] = {"last": "failed, the worker could not connect to the video hub" if "onnect" in type(e).__name__ else f"failed ({type(e).__name__})", "ended": time.time()}
        return {"failed": type(e).__name__}
    finally:
        det.close(); cur = store.get("session")
        if cur and cur["id"] == s["id"]: store.pop("session", None)


@app.function(image=web_image, cpu=0.25, memory=512, region=REGIONS, min_containers=0, max_containers=1, scaledown_window=300)
@modal.concurrent(max_inputs=50)
@modal.asgi_app()
def web():
    import hmac, os
    import session
    from fastapi import FastAPI, HTTPException, Request
    from fastapi.staticfiles import StaticFiles
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None); wrong: list[float] = []

    def member(b: dict) -> str:
        now = time.time(); wrong[:] = [t for t in wrong if now - t < 300]
        if len(wrong) >= 20: raise HTTPException(429, "Too many wrong codes. Wait five minutes.")
        if not hmac.compare_digest(str(b.get("code", "")).encode(), os.environ["TEAM_CODE"].encode()):
            wrong.append(now); raise HTTPException(403, "That team code is not correct.")
        who = re.sub(r"[^a-z0-9]+", "-", str(b.get("name", "")).lower()).strip("-")[:20]
        if not who or who == "monitor": raise HTTPException(400, "Enter your name using English letters.")
        return who

    @api.get("/api/time")
    async def now(): return {"now": time.time() * 1000}

    @api.get("/api/state")
    def state(): return session.current(store)

    @api.post("/api/join")
    def join(b: dict):
        who = member(b)
        # one LiveKit identity per browser, so a laptop and a phone with the same name stay connected together
        dev = re.sub(r"[^a-f0-9]", "", str(b.get("device", "")).lower())[:6]; ident = f"{who}-{dev}" if dev else who
        return {"url": os.environ["LIVEKIT_URL"], "token": make_token(ident, True), "identity": ident}

    @api.post("/api/start")
    def start(b: dict): return session.start(store, member(b), monitor.spawn)

    @api.post("/api/stop")
    def stop(b: dict): return session.stop(store, member(b))

    @api.post("/api/stats")
    async def stats(r: Request):
        raw = await r.body()
        if len(raw) > 60_000: raise HTTPException(413, "Too large")
        import json
        b = json.loads(raw); who = member(b); b.pop("code", None)
        await store.put.aio(f"stat-{who}-{int(time.time())}", b | {"at": time.time()}); return {}

    api.mount("/", StaticFiles(directory="/p0/dist", html=True))
    return api
