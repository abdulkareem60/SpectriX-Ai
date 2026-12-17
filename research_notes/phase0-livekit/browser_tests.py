"""Real Chromium camera -> LiveKit -> worker -> second Chromium viewer. A barcode in the picture shows which clip frame is on screen."""
import asyncio, http.server, json, os, socket, subprocess, threading, time
from functools import partial
from urllib.parse import quote
import cv2, numpy as np
import lab_tests as L
from cloud_worker import RoomWorker, SharedDetector
from playwright.async_api import async_playwright

STRIP = 32  # extra rows under the clip; 16 blocks: 10 bits of frame number + 6 bits of check


def code(k): v = (k << 6) | (k * 37 % 64); return [(v >> (15 - i)) & 1 for i in range(16)]


def read(strip):
    n = strip.shape[1]; bits = [int(strip[10:22, int((i + .25) * n / 16):int((i + .75) * n / 16)].mean() > 128) for i in range(16)]
    v = int("".join(map(str, bits)), 2); k = v >> 6
    return k if k and (v & 63) == k * 37 % 64 else None


def make_clip(clip, out, warm=8, rep=3, limit=0):
    cap = cv2.VideoCapture(L.CLIPS[clip]); W, H = int(cap.get(3)), int(cap.get(4)); fps = cap.get(5)
    p = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H + STRIP}", "-r", str(fps * rep), "-i", "-", "-c:v", "mjpeg", "-q:v", "2", "-pix_fmt", "yuvj420p", out], stdin=subprocess.PIPE)
    k = 0
    while True:
        ok, im = cap.read()
        if not ok or (limit and k >= limit): break
        k += 1; s = np.zeros((STRIP, W, 3), np.uint8)
        for i, b in enumerate(code(k)): s[:, i * W // 16:(i + 1) * W // 16] = 255 * b
        for _ in range(rep if k > 1 else int(warm * fps * rep)): p.stdin.write(np.vstack([im, s]).tobytes())
    p.stdin.close(); p.wait(); return W, H, fps, k


HOOK = """() => { window.seen=[]; const c=document.createElement('canvas'); c.width=160; c.height=4; const g=c.getContext('2d',{willReadFrequently:true});
 const set=()=>{ for(const t of window.phase0.tiles.values()) if(!t.own) t.onFrame=(t,res,ts)=>{ const v=t.video,w=v.videoWidth,h=v.videoHeight,s=h*%d/%d;
  g.drawImage(v,0,h-s*.7,w,s*.4,0,0,160,4); const d=g.getImageData(0,0,160,4).data; let n=0;
  for(let i=0;i<16;i++){let a=0;for(let y=1;y<3;y++)for(let x=i*10+3;x<i*10+7;x++)a+=d[(y*160+x)*4]; n=n*2+(a/8>128?1:0);} const k=n>>6; if(!k||(n&63)!==k*37%%64) return;
  const last=t.boxes[t.boxes.length-1]; window.seen.push([k,res.kind,res.people,last?last.p:null,ts,Date.now()]); } }; set(); setInterval(set,500); }"""


async def run(det, name, clip, seconds=None, delay=.25, kbps=1000, simulcast=False, adaptive=False, max_fps=30.0, limit=0):
    W, H, fps, n = make_clip(clip, "/tmp/cam.mjpeg", limit=limit); HH = H + STRIP; room = f"b-{name}"
    from nigah_worker.zones import Zone
    zones = [Zone(z.id, z.name, tuple((x, y * H / HH) for x, y in z.points)) for z in L.ZONES]
    w = RoomWorker(det, L.TRK, L.RULE, lambda _i: list(zones), max_fps); await w.connect(L.URL, L.token("worker", room)); det.infer_ms.clear()
    rec, ks = [], {}
    import cloud_worker as C
    orig = C.CameraTracker.update
    def upd(self, img): self.k = read(img[-STRIP:]); return orig(self, img)
    C.CameraTracker.update = upd
    async def status():
        while True: w.send("status", w.status(), True); await asyncio.sleep(1)
    st = asyncio.ensure_future(status())
    async with async_playwright() as p:
        args = ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--use-file-for-fake-video-capture=/tmp/cam.mjpeg",
                "--allow-loopback-in-peer-connection", "--disable-features=WebRtcHideLocalIpsWithMdns"]
        cam_b, view_b = await p.chromium.launch(args=args), await p.chromium.launch(args=args)
        cam, view = await cam_b.new_page(), await view_b.new_page(viewport={"width": 1280, "height": 900})
        for pg, who in ((cam, "cam"), (view, "view")):
            pg.on("console", lambda m, who=who: print(who, m.text[:300], flush=True) if m.type == "error" else None); pg.on("pageerror", lambda e, who=who: print(who, e, flush=True))
        link = lambda **k: "http://localhost:8123/#lab=" + quote(json.dumps(dict(url=L.URL, delay=delay, w=W, h=HH, fps=30, kbps=kbps, simulcast=simulcast, adaptive=adaptive, worker="worker") | k))
        await view.goto(link(token=L.token("viewer1", room, False), identity="viewer1")); await view.wait_for_function("phase0.ready||phase0.error", timeout=30000); await view.evaluate(HOOK % (STRIP, HH))
        await cam.goto(link(token=L.token("cam1", room), identity="cam1", share=True)); await cam.wait_for_function("phase0.ready||phase0.error", timeout=30000)
        print("errors:", await cam.evaluate("phase0.error"), await view.evaluate("phase0.error"), flush=True)
        t0 = time.time(); total = seconds or n / fps + 8 + 3
        while time.time() - t0 < total:
            await asyncio.sleep(.02); c = w.cameras.get("cam1")
            if c and c.record is None:
                c.record = rec; sub = c.submit
                def submit(pl, c=c, sub=sub): ks[pl["frame_index"]] = c.tracker.k; sub(pl)
                c.submit = submit
        await view.screenshot(path="/tmp/view.png"); seen = await view.evaluate("seen"); vs = await view.evaluate("phase0.stats"); cs = await cam.evaluate("phase0.stats"); arrived = await view.evaluate("phase0.alerts.map(a=>[a.event.track_id,a.total])")
        await cam_b.close(); await view_b.close()
    st.cancel(); C.CameraTracker.update = orig
    c = w.cameras["cam1"]
    # One pass of the clip: renumber the worker's records by the barcode it saw
    recs, top = [], 0
    for fid, ts, at, done, pl in rec:
        k = ks.get(fid)
        if not k: continue
        if k < top - 50: break
        top = max(top, k); pl = dict(pl, people=[dict(q, box=[q["box"][0], q["box"][1] * HH / H, q["box"][2], q["box"][3] * HH / H]) for q in pl["people"]]); recs.append((k, ts, at, done, pl))
    al = [dict(a, frame_id=ks[a["frame_id"]]) for a in w.alerts if ks.get(a["frame_id"]) and a["received"] <= recs[-1][2]]
    d = np.load({"vtest": "/lab/base/vtest.npz", "pets09-s2l2": "/lab/base/pets.npz"}[clip]); base = np.split(d["boxes"], np.cumsum(d["counts"])[:-1])
    def overlap(k, ppl):
        bs = [(q[1] * W, q[2] * HH, q[3] * W, q[4] * HH) for q in ppl or []]
        return [max((L.iou(b[:4], x) for x in bs), default=0) for b in base[k - 1][base[k - 1][:, 4] >= .5]]
    runs = lambda v: [(a, sum(1 for _ in g)) for a, g in __import__("itertools").groupby(v)]
    still = {"viewer (picture is still, boxes drawn)": [r for r in runs([(s[0] == 1, len(s[2] or [])) for s in seen]) if r[0][0]], "worker (picture is still, people sent)": [r for r in runs([(ks.get(x[0]) == 1, len(x[4]["people"])) for x in rec]) if r[0][0]]}
    use = [s for s in seen if 1 < s[0]]; kinds = {}
    for s in use: kinds[s[1]] = kinds.get(s[1], 0) + 1
    mine = np.array([v for s in use for v in overlap(s[0], s[2])]); late = np.array([v for s in use for v in overlap(s[0], s[3])])
    T = np.array(c.times); T = T[T[:, 1] > T[0][1] + 8]
    out = {"name": name, "simulcast": simulcast, "adaptive": adaptive, "delay": delay, "kbps": kbps, "worker_size": c.size, "received": c.received, "unlabelled": c.unlabelled, "failures": c.failures, "error": c.error,
           "analysed_per_s": round((len(T) - 1) / (T[-1][2] - T[0][2]), 1), "camera_to_worker_ms": L.pct(T[:, 1] - T[:, 0], 1000), "worker_ms": L.pct(T[:, 2] - T[:, 1], 1000),
           "longest_gap_ms": round(float(np.diff(T[:, 2]).max()) * 1000),
           "shown_frames": len(use), "how_boxes_were_matched": kinds, "overlap_p50": round(float(np.median(mine)), 3), "overlap_p10": round(float(np.percentile(mine, 10)), 3), "share_over_0.5": round(float((mine >= .5).mean()), 3),
           "overlap_if_newest_boxes_were_drawn_p50": round(float(np.median(late)), 3), "alert_ms_camera_to_viewer": arrived, "viewer": vs, "camera": cs, "still": still,
           "score": L.score(clip, recs, al)}
    await w.close(); print(json.dumps(out), flush=True); return out, open("/tmp/view.png", "rb").read()


async def main(plan):
    h = http.server.ThreadingHTTPServer(("127.0.0.1", 8123), partial(type("Q", (http.server.SimpleHTTPRequestHandler,), {"log_message": lambda *a: None}), directory="/lab/dist")); threading.Thread(target=h.serve_forever, daemon=True).start()
    s = L.server(); det = SharedDetector("/models/model.pt"); res = []
    try:
        for p in plan:
            try: res.append(await run(det, **p))
            except Exception as e:  # noqa: BLE001
                import traceback; traceback.print_exc(); res.append(({"name": p["name"], "failed": repr(e)}, None))
    finally: s.terminate(); det.close()
    return res
