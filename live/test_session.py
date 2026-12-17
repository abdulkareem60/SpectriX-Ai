"""python test_session.py: limits and Start/Stop rules, without Modal or a camera."""
import asyncio, time, session as S
class D(dict):
    def put(self, k, v, skip_if_exists=False):
        if skip_if_exists and k in self: return False
        self[k] = v; return True
class W:
    connected = True
    def __init__(s, cams): s.cams = cams
    def status(s): return {"cameras": {str(i): {"live": v} for i, v in enumerate(s.cams)}}
    def send(s, *a): pass
go = lambda d, w, s, **k: asyncio.run(S.serve(d, s, w, beat_s=.01, **k))
d, n = D(), []; S.start(d, "a", n.append); S.start(d, "b", n.append); assert len(n) == 1 and S.current(d)["state"] == "starting"
assert go(d, W([0]), n[0], idle_s=.05) == "no camera connected" and S.current(d)["state"] == "off" and S.used_today(d) > 0
S.start(d, "a", n.append); d["beat"] = {"id": n[1]["id"], "at": time.time(), "live": 1}; assert S.current(d)["state"] == "monitoring"
S.stop(d, "b"); assert S.current(d)["state"] == "stopping" and go(d, W([1]), n[1]) == "stopped by b"
S.start(d, "a", n.append); n[2]["until"] = 0; assert go(d, W([1]), n[2]) == "time limit reached"
S.start(d, "a", n.append); d["beat"] = {"id": n[3]["id"], "at": time.time() - 30, "live": 1}; assert S.current(d)["state"] == "reconnecting"
d["beat"]["at"] -= 300; assert S.current(d)["state"] == "failed"; S.start(d, "a", n.append); assert len(n) == 5
d.pop("session"); d["used-" + time.strftime("%Y-%m-%d", time.gmtime())] = S.DAILY_S; assert S.start(d, "a", n.append)["state"] == "limit" and len(n) == 5
def boom(_): raise RuntimeError
d2 = D()
try: S.start(d2, "a", boom)
except RuntimeError: assert "session" not in d2
class Flaky(W):
    """live while n < stop_at; connected as plan(n) says (n counts beats)"""
    def __init__(s, plan, stop_at): s.n, s.plan, s.stop_at = 0, plan, stop_at
    def status(s): s.n += 1; s.connected = s.plan(s.n); return {"cameras": {"0": {"live": s.n < s.stop_at}}}
d, n = D(), []; S.start(d, "a", n.append); s5 = n[-1]
# a short LiveKit drop (about 0.1 s here) must not end monitoring; the session then ends only because the last camera left
assert go(d, Flaky(lambda k: not 5 < k < 15, 80), s5, idle_s=.2, down_s=.5) == "no camera connected"
S.start(d, "a", n.append)
# a drop that never recovers does end it
assert go(d, Flaky(lambda k: k < 5, 10_000), n[-1], idle_s=5, down_s=.2) == "lost the connection to LiveKit"
print("all session checks passed")

# camera identities: the device part keeps a laptop and a phone apart; only dashboard cameras count
CAMS = frozenset({"cam-staging", "cam-2"})
a = S.camera_identity("cam-staging", S.person("Staging@spectrix.test", "u1"), S.device_id("A1B2C3zz"))
b = S.camera_identity("cam-staging", S.person("staging@spectrix.test", "u1"), S.device_id("d4e5f6"))
assert a == "cam-staging.staging-a1b2c3" and a != b and S.camera_of(a, CAMS) == S.camera_of(b, CAMS) == "cam-staging"
assert S.camera_of("view.staging-a1b2c3", CAMS) is None and S.camera_of("cam-9.x-1", CAMS) is None and S.camera_of("monitor", CAMS) is None
assert S.person(None, "Ab-12_cd") == "ab12cd" and S.person("", "") == "user" and S.device_id("<script>") == "c"
print("identity checks passed")
