"""SpectriX Ai live monitoring on Modal, for the staging dashboard: camera passes, Start/Stop, and one GPU worker.

Signed-in dashboard users (Firebase ID token with an operator role, the same check as the API) get LiveKit passes and
can start or stop monitoring. The GPU worker reads each camera's zones from the staging API and sends genuine
zone-entry alerts, their snapshots and a preview frame to it with the worker key, so alerts land in the normal
incident history.

Deploy (from the repository root):   sh live/run.sh deploy live/app.py
Needs two Modal secrets: `custom-secret` (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) and `spectrix-live-api`
(NIGAHSENSE_API_URL, NIGAHSENSE_WORKER_KEY). The YOLO weights come from SPECTRIX_YOLO_WEIGHTS (a local .pt file).
"""
import os, time
from pathlib import Path
import modal

HERE = Path(__file__).parent
WORKER = HERE.parent / "worker"
WEIGHTS = Path(os.environ.get("SPECTRIX_YOLO_WEIGHTS", WORKER / "models" / "yolo26s.pt"))
APP_NAME, ROOM, REGIONS = "spectrix-live", "spectrix-staging", ["ap", "me"]
FIREBASE_PROJECT = "spectrix-ai-staging"
OPERATOR_ROLES = frozenset({"operator", "supervisor", "admin"})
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
    .env({"YOLO_OFFLINE": "true", "YOLO_CONFIG_DIR": "/tmp", "PYTHONPATH": "/live"})
)
web_image = (modal.Image.debian_slim(python_version="3.14").pip_install("fastapi==0.162.2", "livekit-api==2.0.1", "google-auth==2.63.7", "requests==2.34.2")
             .env({"PYTHONPATH": "/live"}))
if modal.is_local():
    gpu_image = (gpu_image.add_local_file(WEIGHTS, "/models/model.pt").add_local_dir(WORKER / "nigah_worker", "/live/nigah_worker", ignore=["__pycache__"])
                 .add_local_dir(WORKER / "config/trackers", "/live/trackers").add_local_file(HERE / "cloud_worker.py", "/live/cloud_worker.py")
                 .add_local_file(HERE / "session.py", "/live/session.py"))
    web_image = web_image.add_local_file(HERE / "session.py", "/live/session.py")
app = modal.App(APP_NAME, secrets=[modal.Secret.from_name("custom-secret"), modal.Secret.from_name("spectrix-live-api")])
store = modal.Dict.from_name(APP_NAME, create_if_missing=True)


@app.function(image=gpu_image, gpu="T4", cpu=4.0, memory=6144, region=REGIONS, min_containers=0, max_containers=1, scaledown_window=2,
              timeout=3900, startup_timeout=300, retries=0)
def monitor(s: dict) -> dict:
    import asyncio
    import session
    from cloud_worker import ApiLink, RoomWorker, SharedDetector
    if (store.get("session") or {}).get("id") != s["id"] or time.time() > s["until"]: return {"skipped": True}  # cancelled while starting
    det = SharedDetector("/models/model.pt")

    async def go():
        api = ApiLink(os.environ["NIGAHSENSE_API_URL"], os.environ["NIGAHSENSE_WORKER_KEY"].strip())
        w = RoomWorker(det, "/live/trackers/bytetrack-nigah.yaml", RULE, lambda _c: [], 30.0, allowed=CAMERAS, api=api)
        try:
            await w.connect(os.environ["LIVEKIT_URL"], session.make_token("monitor", ROOM, False, True))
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
        store["last"] = {"last": "failed, the worker could not connect to the video service" if "onnect" in type(e).__name__ else f"failed ({type(e).__name__})", "ended": time.time()}
        return {"failed": type(e).__name__}
    finally:
        det.close(); cur = store.get("session")
        if cur and cur["id"] == s["id"]: store.pop("session", None)


# No region limit for this small CPU service: in the Asia/Middle East regions it sometimes waited minutes for a CPU.
@app.function(image=web_image, cpu=0.25, memory=512, min_containers=0, max_containers=1, scaledown_window=300)
@modal.concurrent(max_inputs=50)
@modal.asgi_app()
def web():
    import asyncio
    import google.auth.transport.requests
    import requests
    import session
    from fastapi import Depends, FastAPI, Header, HTTPException
    from fastapi.middleware.cors import CORSMiddleware
    from google.oauth2 import id_token
    from livekit import api as lk

    # Firebase ID tokens are checked against Google's public keys, as firebase-admin does. (firebase-admin itself
    # looks for Google Cloud credentials first, which do not exist here, and waits about a minute for them.)
    google_req = google.auth.transport.requests.Request(session=requests.Session())
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    api.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["GET", "POST"], allow_headers=["Authorization", "Content-Type"], max_age=600)

    def operator(authorization: str = Header(default="")) -> dict:  # runs in a worker thread (blocking key fetch)
        """The same check as the API: a valid Firebase ID token whose `role` claim is an operator role."""
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise HTTPException(401, "Sign in required.")
        try:
            claims = id_token.verify_firebase_token(token, google_req, audience=FIREBASE_PROJECT, clock_skew_in_seconds=10)
            if claims.get("iss") != f"https://securetoken.google.com/{FIREBASE_PROJECT}" or not claims.get("sub"):
                raise ValueError("wrong issuer")
        except Exception:
            raise HTTPException(401, "The sign-in token is invalid or expired.") from None
        if claims.get("role") not in OPERATOR_ROLES:
            raise HTTPException(403, "This account is not allowed to use live monitoring.")
        return {"who": session.person(claims.get("email"), str(claims.get("uid") or claims.get("sub"))), "uid": claims.get("uid")}

    async def in_room() -> list[str]:
        lkapi = lk.LiveKitAPI()
        try:
            r = await lkapi.room.list_participants(lk.ListParticipantsRequest(room=ROOM))
            return [p.identity for p in r.participants]
        except Exception:  # noqa: BLE001 - an empty room may not exist yet
            return []
        finally:
            await lkapi.aclose()

    @api.get("/api/time")
    async def now(): return {"now": time.time() * 1000}

    @api.get("/api/state")
    def state(_u: dict = Depends(operator)): return session.current(store)

    @api.post("/api/join")
    async def join(b: dict, u: dict = Depends(operator)):
        """A pass to watch, or (with `camera`) to send one device's camera as that dashboard camera."""
        dev = session.device_id(b.get("device"))
        cam = str(b.get("camera") or "")
        if not cam:
            return {"url": os.environ["LIVEKIT_URL"], "token": session.make_token(session.viewer_identity(u["who"], dev), ROOM, False), "identity": session.viewer_identity(u["who"], dev)}
        if cam not in CAMERAS:
            raise HTTPException(400, "Unknown camera.")
        ident = session.camera_identity(cam, u["who"], dev)
        other = [p for p in await in_room() if session.camera_of(p, CAMERAS) == cam and p != ident]
        if other:
            raise HTTPException(409, "Another device is already sending this camera. Choose another camera or stop that device first.")
        return {"url": os.environ["LIVEKIT_URL"], "token": session.make_token(ident, ROOM, True), "identity": ident}

    @api.post("/api/start")
    async def start(u: dict = Depends(operator)): return await asyncio.to_thread(session.start, store, u["who"], monitor.spawn)

    @api.post("/api/stop")
    async def stop(u: dict = Depends(operator)): return await asyncio.to_thread(session.stop, store, u["who"])

    return api
