"""Runs inside the Modal lab container: LiveKit server + test cameras + the real worker, scored against ground truth."""
import asyncio, json, os, subprocess, sys, time
from pathlib import Path
import cv2, numpy as np, psutil
from livekit import api
from livekit import rtc
from nigah_worker import evaluation as E
from nigah_worker.config import load_config
from nigah_worker.zones import Zone, anchor_point
from cloud_worker import RoomWorker, SharedDetector

URL, KEY, SECRET = "ws://127.0.0.1:7880", "labkey", "lab-only-secret-not-used-anywhere-else-0000"
CLIPS = {"vtest": "/lab/samples/vtest.avi", "pets09-s2l2": "/lab/samples/PETS09-S2L2-raw.webm"}
CFG = load_config("/lab/config/worker.example.toml"); TRK = "/lab/config/trackers/bytetrack-nigah.yaml"
RULE = (CFG.rule.min_score, CFG.rule.confirm_frames, CFG.rule.exit_frames, CFG.rule.track_gap_seconds, CFG.rule.reentry_cooldown_seconds, CFG.rule.anchor)
ZONES = [Zone(z.id, z.name, tuple(z.points)) for z in CFG.zones]
pct = lambda v, scale=1: None if not len(v) else {"p50": round(float(np.percentile(v, 50)) * scale, 1), "p95": round(float(np.percentile(v, 95)) * scale, 1), "max": round(float(np.max(v)) * scale, 1)}


def server():
    Path("/tmp/lk.yaml").write_text(json.dumps({"port": 7880, "bind_addresses": ["127.0.0.1"], "keys": {KEY: SECRET}, "logging": {"level": "warn"},
        "rtc": {"tcp_port": 7881, "port_range_start": 50000, "port_range_end": 50200, "node_ip": "127.0.0.1", "use_external_ip": False, "enable_loopback_candidate": True}}))
    p = subprocess.Popen(["livekit-server", "--config", "/tmp/lk.yaml"], stdout=open("/tmp/lk.log", "w"), stderr=subprocess.STDOUT)
    time.sleep(2)
    if p.poll() is not None: raise RuntimeError(open("/tmp/lk.log").read())
    return p


def token(who, room, publish=True, hidden=False):
    return api.AccessToken(KEY, SECRET).with_identity(who).with_grants(api.VideoGrants(room_join=True, room=room, can_publish=publish, can_publish_data=True, can_subscribe=True, hidden=hidden)).to_jwt()


def score(clip, recs, alerts, offset=0):
    """Same scoring as every earlier test: alerts are matched to the hand-checked people in the clip."""
    cap = cv2.VideoCapture(CLIPS[clip]); n = 0
    while cap.grab(): n += 1
    W, H = int(cap.get(3)), int(cap.get(4))
    from nigah_worker.detection import TrackedPerson
    tracks = [None] * n; tracks[0] = []
    for fid, _ts, _at, _done, p in recs:
        if 1 <= fid <= n: tracks[fid - 1] = [TrackedPerson(q["track_id"], (q["box"][0] * W, q["box"][1] * H, q["box"][2] * W, q["box"][3] * H), q["score"]) for q in p["people"]]
    ents = []
    for a in alerts:
        k = a["frame_id"] - 1; q = next(q for f, ts, at, _d, p in recs if f == a["frame_id"] and at == a["received"] for q in p["people"] if q["track_id"] == a["event"]["track_id"])["box"]
        box = (q[0] * W, q[1] * H, q[2] * W, q[3] * H); ax, ay = anchor_point(box, W, H, CFG.rule.anchor)
        ents.append({"frame": k, "zone_id": a["event"]["zone_id"], "track_id": a["event"]["track_id"], "score": a["event"]["detection_score"], "feet": [round(ax * W), round(ay * H)]})
    truth = json.loads(Path(f"/lab/truth/{clip}.json").read_text())
    s = E.score(ents, tracks, truth, W, H, CFG.rule.anchor)
    # box quality against the same model on the original, uncompressed-by-us frames
    d = np.load({"vtest": "/lab/base/vtest.npz", "pets09-s2l2": "/lab/base/pets.npz"}[clip]); base = np.split(d["boxes"], np.cumsum(d["counts"])[:-1]); ious = []
    for k, t in enumerate(tracks):
        if t is None or k == 0: continue
        for b in base[k][base[k][:, 4] >= 0.5]: ious.append(max((iou(b[:4], p.box) for p in t), default=0))
    return {k: s[k] for k in ("true_entries", "correct", "missed", "duplicates", "false_alerts", "id_switches", "missed_people")} | {
        "alert_frames": [e["frame"] for e in ents], "frames": n, "analysed": sum(t is not None for t in tracks),
        "box_iou_vs_original_p50": round(float(np.median(ious)), 3), "found_share": round(float((np.array(ious) >= .5).mean()), 3)}


def iou(a, b):
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3]); i = max(0, x2 - x1) * max(0, y2 - y1)
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i + 1e-9)


async def run(det, name, cams, max_fps=30.0, viewers=0):
    """cams: list of (id, clip path or clip name, kbps, seconds)"""
    room = f"r-{name}"; w = RoomWorker(det, TRK, RULE, lambda _i: list(ZONES), max_fps); await w.connect(URL, token("worker", room))
    det.infer_ms.clear(); det.batches.clear()
    watch = []
    for i in range(viewers):  # people watching: they receive video, they never ask for detection
        r = rtc.Room(); seen = {"n": 0, "boxes": 0}
        async def drain(track, seen=seen):
            s = rtc.VideoStream.from_track(track=track, capacity=1)
            async for _ in s: seen["n"] += 1
            await s.aclose()
        r.on("track_subscribed", lambda t, *_a, d=drain: asyncio.ensure_future(d(t)))
        r.on("data_received", lambda p, seen=seen: seen.__setitem__("boxes", seen["boxes"] + (p.topic == "boxes")))
        await r.connect(URL, token(f"viewer{i}", room, False)); watch.append((r, seen))
    me = psutil.Process(); me.cpu_percent(); t0 = time.time(); c0 = me.cpu_times()
    ps = [subprocess.Popen([sys.executable, "/lab/bot.py", "--url", URL, "--token", token(i, room), "--clip", CLIPS.get(c, c), "--kbps", str(k), "--seconds", str(s)]) for i, c, k, s in cams]
    recs = {}
    while any(p.poll() is None for p in ps):
        await asyncio.sleep(.05)
        for i, c in w.cameras.items():
            if c.record is None: c.record = recs.setdefault(i, [])
    c1 = me.cpu_times(); wall = time.time() - t0
    out = {"name": name, "max_fps": max_fps, "wall_s": round(wall), "worker_cpu_cores": round((c1.user + c1.system - c0.user - c0.system) / wall, 2),
           "gpu_batch_ms": pct(list(det.infer_ms)), "batch_mean": round(float(np.mean(det.batches or [0])), 2), "gpu_busy": round(sum(det.infer_ms) / 1000 / wall, 2), "cameras": {},
           "viewers": [s | {} for _r, s in watch], "detector_calls": int(sum(det.batches)), "send_errors": w.send_errors}
    for i, clip, kbps, s in cams:
        c = w.cameras.get(i)
        if c is None: out["cameras"][i] = {"error": "never arrived"}; continue
        times = np.array(c.times); warm = times[0][1] + 8; t = times[times[:, 1] > warm]; gap = np.diff(t[:, 2]); span = t[-1][2] - t[0][2]
        r = {"kbps": kbps, "size": c.size, "received": c.received, "analysed_per_s": round((len(t) - 1) / span, 1), "unlabelled": c.unlabelled,
             "camera_to_worker_ms": pct(t[:, 1] - t[:, 0], 1000), "worker_ms": pct(t[:, 2] - t[:, 1], 1000), "longest_gap_ms": round(gap.max() * 1000), "error": c.error}
        al = [a for a in w.alerts if a["event"]["camera_id"] == i]
        if clip in CLIPS: r |= score(clip, recs[i], al)
        out["cameras"][i] = r
    await w.close()
    for r, _ in watch: await r.disconnect()
    print(json.dumps(out), flush=True)
    return out


async def main(plan):
    s = server(); det = SharedDetector("/models/model.pt"); res = []
    import torch
    print(torch.cuda.get_device_name(0), os.cpu_count(), "cpus", flush=True)
    try:
        for p in plan:
            try: res.append(await (lifecycle(det) if p["name"] == "lifecycle" else run(det, **p)))
            except Exception as e:  # noqa: BLE001 - keep the other results
                import traceback; traceback.print_exc(); res.append({"name": p["name"], "failed": repr(e)})
    finally:
        s.terminate(); det.close()
    return res


async def lifecycle(det):
    """A camera drops for 8 s and returns, then leaves for good: the real session loop must keep going, then stop itself."""
    import session as S
    class D(dict):
        def put(self, k, v, skip_if_exists=False):
            if skip_if_exists and k in self: return False
            self[k] = v; return True
    store, made, ev = D(), [], []; S.start(store, "lab", made.append); s = made[0]
    w = RoomWorker(det, TRK, RULE, lambda _i: list(ZONES)); await w.connect(URL, token("worker", "life")); t0 = time.time()
    loop = asyncio.ensure_future(S.serve(store, s, w, idle_s=15, beat_s=.5))
    cam = lambda: subprocess.Popen([sys.executable, "/lab/bot.py", "--url", URL, "--token", token("c", "life"), "--clip", CLIPS["vtest"], "--seconds", "40", "--warm", "0"])
    async def watch(secs, label):
        a, seen = time.time(), []
        while time.time() - a < secs and not loop.done():
            st = S.current(store)["state"]
            if not seen or seen[-1][1] != st: seen.append((round(time.time() - t0, 1), st))
            await asyncio.sleep(.2)
        ev.append({label: seen})
    c = cam(); await watch(15, "first connection"); c.kill(); killed = time.time(); n = w.cameras["c"].analysed; await watch(8, "camera killed"); c = cam()
    while w.cameras["c"].last_analysed < killed + 4 and time.time() - killed < 60: await asyncio.sleep(.05)
    ev.append({"analysed again after it came back (s)": round(w.cameras["c"].last_analysed - killed - 8, 1)}); await watch(10, "second connection")
    c.kill(); gone = time.time(); reason = await asyncio.wait_for(loop, 90); ev.append({"stopped because": reason, "seconds after the camera left": round(time.time() - gone, 1), "state": S.current(store)["state"]})
    await w.close(); print(json.dumps(ev), flush=True); return {"name": "lifecycle", "events": ev}
