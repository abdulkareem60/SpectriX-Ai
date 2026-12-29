"""Runs inside the lab container (see lab_api.py)."""
import asyncio, json, subprocess, sys, threading, time
from datetime import UTC, datetime
from pathlib import Path
import httpx
from livekit import api

LK_URL, KEY, SECRET = "ws://127.0.0.1:7880", "labkey", "lab-only-secret-not-used-anywhere-else-0000"
API, WORKER_KEY, CAM = "http://127.0.0.1:8000", "lab-worker-key-0000000000", "cam-staging"
OPS = {"Authorization": "Bearer lab"}


def livekit_server():
    Path("/tmp/lk.yaml").write_text(json.dumps({"port": 7880, "bind_addresses": ["127.0.0.1"], "keys": {KEY: SECRET}, "logging": {"level": "warn"},
        "rtc": {"tcp_port": 7881, "port_range_start": 50000, "port_range_end": 50200, "node_ip": "127.0.0.1", "use_external_ip": False, "enable_loopback_candidate": True}}))
    p = subprocess.Popen(["livekit-server", "--config", "/tmp/lk.yaml"], stdout=open("/tmp/lk.log", "w"), stderr=subprocess.STDOUT)
    time.sleep(2)
    return p


def staging_api():
    """The real staging API, memory storage, and a sign-in check that accepts the lab's operator token."""
    import uvicorn
    from app.config import Settings, get_settings
    from app.main import app
    from app.security import get_token_verifier

    class Lab:
        def verify(self, token): return {"uid": "lab-supervisor", "role": "supervisor", "email": "lab@spectrix.test"}
    settings = Settings(app_env="test", storage_backend="memory", worker_api_keys=WORKER_KEY, firebase_project_id="demo-nigahsense")
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_token_verifier] = lambda: Lab()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8000, log_level="warning"))
    threading.Thread(target=server.run, daemon=True).start()
    for _ in range(100):
        try:
            if httpx.get(API + "/health", timeout=1).status_code == 200: return server
        except httpx.HTTPError:
            pass
        time.sleep(.1)
    raise RuntimeError("the lab API did not start")


def token(who, room, publish=True, data=False):
    return api.AccessToken(KEY, SECRET).with_identity(who).with_grants(api.VideoGrants(room_join=True, room=room, can_publish=publish, can_publish_data=data, can_subscribe=True)).to_jwt()


async def main():
    from cloud_worker import ApiLink, RoomWorker, SharedDetector
    from nigah_worker.config import load_config
    lk, server = livekit_server(), staging_api()
    cfg = load_config("/lab/config/worker.example.toml"); z = cfg.zones[0]
    rule = (cfg.rule.min_score, cfg.rule.confirm_frames, cfg.rule.exit_frames, cfg.rule.track_gap_seconds, cfg.rule.reentry_cooldown_seconds, cfg.rule.anchor)
    zone = {"schema_version": "1.0", "camera_id": CAM, "zone_id": z.id, "name": z.name, "kind": "restricted", "enabled": True, "version": 1,
            "points": [{"x": x, "y": y} for x, y in z.points], "reference_frame": {"width": 768, "height": 576, "captured_at": datetime.now(UTC).isoformat()}}
    out = {"zone_saved": httpx.put(f"{API}/v1/cameras/{CAM}/zones/{z.id}", json=zone, headers=OPS).status_code}
    det = SharedDetector("/models/model.pt")
    w = RoomWorker(det, "/lab/config/trackers/bytetrack-nigah.yaml", rule, lambda _c: [], 30.0, allowed=frozenset({CAM, "cam-2"}),
                   api=ApiLink(API, WORKER_KEY, zone_poll_seconds=5, work_dir="/tmp/live"))
    await w.connect(LK_URL, token("monitor", "lab", False, True))
    # a device of the right camera, then one that is not a dashboard camera (must be ignored)
    bots = [subprocess.Popen([sys.executable, "/lab/bot.py", "--url", LK_URL, "--token", token(i, "lab"), "--clip", "/lab/samples/vtest.avi", "--warm", "4"])
            for i in (f"{CAM}.lab-a1b2c3", "view.lab-d4e5f6")]
    t0, statuses = time.time(), []
    while any(b.poll() is None for b in bots):
        await asyncio.sleep(1)
        st = w.status()["cameras"].get(CAM)
        if st: statuses.append((round(time.time() - t0), st["live"], st["analysed_fps"], st["zones_loaded"], len(st["zones"])))
    await asyncio.sleep(3)
    c = w.cameras.get(CAM)
    out |= {"cameras_seen": sorted(w.cameras), "device": c.device if c else None, "analysed": c.analysed if c else 0, "error": c.error if c else None,
            "status_samples": statuses[::5], "alerts_in_room": len(w.alerts)}
    await w.close()  # flushes the event publisher and the snapshot uploader
    inc = httpx.get(f"{API}/v1/incidents", headers=OPS, params={"limit": 50}).json()
    items = inc.get("items") or inc.get("incidents") or []
    out["incidents"] = [{k: i.get(k) for k in ("camera_id", "zone_id", "track_id", "status", "event_count", "occurred_at")} for i in items]
    uris = [e["uri"] for i in items for e in (i.get("evidence") or []) if e.get("uri")]
    out["snapshots"] = [httpx.get(f"{API}/v1/{u}", headers=OPS).status_code for u in uris]
    out["preview"] = httpx.get(f"{API}/v1/cameras/{CAM}/preview", headers=OPS).status_code
    out["events_sent"], out["events_failed"] = w.publisher.sent, w.publisher.failed
    det.close(); lk.terminate(); server.should_exit = True
    return out
