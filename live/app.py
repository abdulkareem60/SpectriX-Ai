"""SpectriX Ai live monitoring on Modal, for the staging dashboard: camera passes, Start/Stop, and one GPU worker.

Monitoring is private to the browser profile that starts it. Browsers never call this service's controls: they ask
the SpectriX API (/v1/live/*), which checks the sign-in and the browser key and then calls /internal/* here with the
runner key. Each browser gets its own LiveKit room, and the session's GPU worker sends its alerts, snapshots and
preview frames to the API with that session's own ingest token, so they are stored as that browser's.
Browsers call only /api/time here (the clock for the video overlay).

Deploy (from the repository root):   sh live/run.sh deploy live/app.py
Needs two Modal secrets: `custom-secret` (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) and `spectrix-live-api`
(NIGAHSENSE_API_URL, LIVE_RUNNER_KEY: the same value as the API's LIVE_RUNNER_KEY). The YOLO weights come from
SPECTRIX_YOLO_WEIGHTS (a local .pt file).

Possible-weapon alerts (staging flag, off by default): give SPECTRIX_WEAPON_MODEL=<path to the ECE Connect T1 ONNX file>
at deploy. Its SHA-256 must be WEAPON_MODEL_SHA256 (see worker/README.md for where it comes from). Optional tuning:
SPECTRIX_WEAPON_CONFIDENCE, SPECTRIX_WEAPON_MIN_HITS, SPECTRIX_WEAPON_MAX_MISSED, SPECTRIX_WEAPON_FRAME_INTERVAL,
SPECTRIX_WEAPON_TILES=on (also check parts of the picture, for small weapons).
Deploy again without SPECTRIX_WEAPON_MODEL to turn it off.
"""
import hashlib, os, time
from pathlib import Path
import modal

HERE = Path(__file__).parent
WORKER = HERE.parent / "worker"
WEIGHTS = Path(os.environ.get("SPECTRIX_YOLO_WEIGHTS", WORKER / "models" / "yolo26s.pt"))
# Registered People: a folder with the YuNet and SFace ONNX files (worker/nigah_worker/faces.py). Unset: no face matching.
FACE_MODELS = os.environ.get("SPECTRIX_FACE_MODEL_DIR", "")
# Possible weapons: ECE-Software/connect-t1-weapon-fp32 model.onnx at revision c7a093b (file last changed in f62da8f).
WEAPON_MODEL = os.environ.get("SPECTRIX_WEAPON_MODEL", "")
WEAPON_MODEL_SHA256 = "d300e36bb5c1939e0ca0717e7523fcee93d8a4cb502ec407e21f596d26935068"
WEAPON_ENV = {"WEAPON_DETECTION": "off"}
if WEAPON_MODEL and modal.is_local():
    digest = hashlib.sha256(Path(WEAPON_MODEL).read_bytes()).hexdigest()
    if digest != WEAPON_MODEL_SHA256:
        raise SystemExit(f"SPECTRIX_WEAPON_MODEL has SHA-256 {digest}, not the pinned {WEAPON_MODEL_SHA256}; refusing to deploy it")
    WEAPON_ENV = {"WEAPON_DETECTION": "on", "WEAPON_MODEL": "/models/weapon.onnx",
                  **{k: os.environ[f"SPECTRIX_{k}"] for k in ("WEAPON_CONFIDENCE", "WEAPON_MIN_HITS", "WEAPON_MAX_MISSED", "WEAPON_FRAME_INTERVAL",
                                                          "WEAPON_TILES")
                     if os.environ.get(f"SPECTRIX_{k}")}}
APP_NAME, REGIONS = "spectrix-live", ["ap", "me"]
# Dashboard cameras a device may publish as. Must match NEXT_PUBLIC_LIVE_CAMERAS on the website.
CAMERAS = frozenset({"cam-staging", "cam-2", "cam-3", "cam-4"})
ORIGINS = ["https://spectrixai-staging.vercel.app", "https://spectrix-staging.vercel.app",
           "https://spectrix-ai-staging-branch.vercel.app", "http://localhost:3000"]
# Same rule settings as the staging worker: min score, confirm frames, exit frames, track gap s, re-entry cooldown s.
# The middle of a person counts, because a laptop camera rarely sees feet.
RULE = (0.40, 3, 5, 5.0, 30.0, "center")

gpu_image = (
    modal.Image.debian_slim(python_version="3.14")
    .apt_install("libgl1", "libglib2.0-0", "libxcb1", "libsm6", "libxext6")
    .pip_install("torch==2.15.0", "torchvision==0.29.2", "ultralytics==8.4.210", "opencv-python==5.0.0.93", "numpy==2.5.4", "lap==0.5.14")
    .pip_install("livekit==1.3.0", "livekit-api==2.0.1", "httpx==0.28.1", "pydantic==2.14.3", "pydantic-settings==2.16.2")
    .pip_install("onnxruntime==1.32.0")  # possible-weapon model, on the CPU so it never competes with person detection
    .env({"YOLO_OFFLINE": "true", "YOLO_CONFIG_DIR": "/tmp", "PYTHONPATH": "/live", **WEAPON_ENV})
)
web_image = (modal.Image.debian_slim(python_version="3.14").pip_install("fastapi==0.162.2", "livekit-api==2.0.1")
             .env({"PYTHONPATH": "/live"}))
if modal.is_local():
    gpu_image = (gpu_image.add_local_file(WEIGHTS, "/models/model.pt").add_local_dir(WORKER / "nigah_worker", "/live/nigah_worker", ignore=["__pycache__"])
                 .add_local_dir(WORKER / "config/trackers", "/live/trackers").add_local_file(HERE / "cloud_worker.py", "/live/cloud_worker.py")
                 .add_local_file(HERE / "session.py", "/live/session.py"))
    if FACE_MODELS:
        gpu_image = gpu_image.add_local_dir(FACE_MODELS, "/models/faces")
    if WEAPON_ENV["WEAPON_DETECTION"] == "on":
        gpu_image = gpu_image.add_local_file(WEAPON_MODEL, "/models/weapon.onnx")
    web_image = web_image.add_local_file(HERE / "session.py", "/live/session.py")
app = modal.App(APP_NAME, secrets=[modal.Secret.from_name("custom-secret"), modal.Secret.from_name("spectrix-live-api")])
store = modal.Dict.from_name(APP_NAME, create_if_missing=True)


@app.function(image=gpu_image, gpu="T4", cpu=4.0, memory=6144, region=REGIONS, min_containers=0, max_containers=1, scaledown_window=2,
              timeout=3900, startup_timeout=300, retries=0)
def monitor(s: dict) -> dict:
    import asyncio
    import logging
    import session
    from cloud_worker import ApiLink, RoomWorker, SharedDetector
    logging.basicConfig(format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("spectrix_live").setLevel(logging.INFO)  # picture size, direction and rate of each camera
    if (store.get("session") or {}).get("id") != s["id"] or time.time() > s["until"]: return {"skipped": True}  # cancelled while starting
    det = SharedDetector("/models/model.pt")

    api_url = os.environ["NIGAHSENSE_API_URL"].rstrip("/")

    async def go():
        api = ApiLink(api_url, s["token"])  # this session's ingest token: its data is stored as the starting browser's
        w = RoomWorker(det, "/live/trackers/bytetrack-nigah.yaml", RULE, lambda _c: [], 30.0, allowed=CAMERAS, api=api)
        try:
            await w.connect(os.environ["LIVEKIT_URL"], session.make_token("monitor", s["room"], False, True))
            reason = await session.serve(store, s, w)
            store[f"run-{s['id']}"] = {"session": s, "reason": reason, "ended": time.time(), "alerts": len(w.alerts),
                                        "cameras": {c.id: {"analysed": c.analysed, "failures": c.failures, "error": c.error} for c in w.cameras.values()},
                                        "events_sent": w.publisher.sent if w.publisher else 0, "events_failed": w.publisher.failed if w.publisher else 0}
            return {"reason": reason}
        finally:
            await w.close()
    try: return asyncio.run(go())
    except Exception as e:  # noqa: BLE001 - tell the dashboard why, then release the GPU
        print("session failed:", type(e).__name__, e, flush=True)
        store[f"last-{s['owner']}"] = {"last": "failed, the worker could not connect to the video service" if "onnect" in type(e).__name__ else f"failed ({type(e).__name__})", "ended": time.time()}
        return {"failed": type(e).__name__}
    finally:
        det.close(); cur = store.get("session")
        if cur and cur["id"] == s["id"]: store.pop("session", None)
        try:  # the ingest token stops working shortly after this
            import httpx
            httpx.post(f"{api_url}/v1/worker/session/end", headers={"X-Worker-Key": s["token"]}, timeout=10)
        except Exception as e:  # noqa: BLE001 - it also expires on its own
            print("could not report the session end:", type(e).__name__, flush=True)


# No region limit for this small CPU service: in the Asia/Middle East regions it sometimes waited minutes for a CPU.
@app.function(image=web_image, cpu=0.25, memory=512, min_containers=0, max_containers=1, scaledown_window=300)
@modal.concurrent(max_inputs=50)
@modal.asgi_app()
def web():
    import asyncio
    import hmac

    import session
    from fastapi import Depends, FastAPI, Header, HTTPException
    from fastapi.middleware.cors import CORSMiddleware
    from livekit import api as lk

    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    # Browsers may read only the clock. Everything else is called by the SpectriX API, server to server.
    api.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["GET"], allow_headers=[], max_age=600)

    def from_api(x_runner_key: str = Header(default="")) -> None:
        """Only the SpectriX API holds the runner key; it has already checked the sign-in and the browser."""
        expected = os.environ.get("LIVE_RUNNER_KEY", "").strip()
        if not expected:
            raise HTTPException(503, "The runner key is not set up.")
        if not hmac.compare_digest(x_runner_key.encode(), expected.encode()):
            raise HTTPException(401, "Not allowed.")

    def room_name(raw) -> str:
        room = str(raw or "")
        if not (room.startswith("spx-") and len(room) == 28 and all(c in "0123456789abcdef" for c in room[4:])):
            raise HTTPException(400, "Unknown room.")
        return room

    async def in_room(room: str) -> list[str]:
        lkapi = lk.LiveKitAPI()
        try:
            r = await lkapi.room.list_participants(lk.ListParticipantsRequest(room=room))
            return [p.identity for p in r.participants]
        except Exception:  # noqa: BLE001 - an empty room may not exist yet
            return []
        finally:
            await lkapi.aclose()

    @api.get("/api/time")
    async def now(): return {"now": time.time() * 1000}

    @api.post("/internal/state", dependencies=[Depends(from_api)])
    def state(b: dict): return session.current(store, str(b.get("owner") or "") or None)

    @api.post("/internal/join", dependencies=[Depends(from_api)])
    async def join(b: dict):
        """A pass for the browser's own room: to watch, or (with `camera`) to send one device's camera as that camera."""
        room, dev, cam = room_name(b.get("room")), session.device_id(b.get("device")), str(b.get("camera") or "")
        if not cam:
            ident = session.viewer_identity("b", dev)
            return {"url": os.environ["LIVEKIT_URL"], "token": session.make_token(ident, room, False), "identity": ident}
        if cam not in CAMERAS:
            raise HTTPException(400, "Unknown camera.")
        ident = session.camera_identity(cam, "b", dev)
        if [p for p in await in_room(room) if session.camera_of(p, CAMERAS) == cam and p != ident]:
            raise HTTPException(409, "Another device is already sending this camera. Choose another camera or stop that device first.")
        return {"url": os.environ["LIVEKIT_URL"], "token": session.make_token(ident, room, True), "identity": ident}

    @api.post("/internal/start", dependencies=[Depends(from_api)])
    async def start(b: dict):
        req = {"id": str(b.get("id") or ""), "owner": str(b.get("owner") or ""), "room": room_name(b.get("room")), "token": str(b.get("token") or "")}
        if not (req["id"] and req["owner"] and req["token"].startswith("ses_")):
            raise HTTPException(400, "A session needs an id, an owner and a token.")
        return await asyncio.to_thread(session.start, store, req, monitor.spawn)

    @api.post("/internal/stop", dependencies=[Depends(from_api)])
    async def stop(b: dict):
        owner = str(b.get("owner") or "")
        if not owner:
            raise HTTPException(400, "Missing owner.")
        return await asyncio.to_thread(session.stop, store, owner)

    return api
