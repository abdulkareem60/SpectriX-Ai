"""python test_cloud_weapons.py: the GPU worker's possible-weapon flag and alert handling, without Modal, LiveKit or a GPU.

A stand-in `livekit` module is installed only for this test, so cloud_worker can be imported where LiveKit is not."""
import os, sys, tempfile, threading, time, types
from pathlib import Path

HERE = Path(__file__).parent
sys.path[:0] = [str(HERE), str(HERE.parent / "worker")]
lk = types.ModuleType("livekit"); lk.rtc = types.SimpleNamespace(VideoFrame=object, VideoFrameEvent=object, Room=object, VideoStream=object,
                                                                TrackKind=types.SimpleNamespace(KIND_VIDEO=2), VideoBufferType=types.SimpleNamespace(RGBA=0))
sys.modules.setdefault("livekit", lk); sys.modules.setdefault("livekit.rtc", lk.rtc)

import cloud_worker as CW  # noqa: E402

# 1. Off unless WEAPON_DETECTION=on AND the model file is there.
for k in ("WEAPON_DETECTION", "WEAPON_MODEL", "WEAPON_CONFIDENCE", "WEAPON_MIN_HITS"):
    os.environ.pop(k, None)
assert CW.WeaponSettings.from_env().enabled is False
os.environ["WEAPON_DETECTION"] = "on"; os.environ["WEAPON_MODEL"] = str(HERE / "no-such-model.onnx")
assert CW.WeaponSettings.from_env().enabled is False  # flag on, model missing: still off
with tempfile.NamedTemporaryFile(suffix=".onnx", delete=False) as f:
    f.write(b"x")
os.environ["WEAPON_MODEL"] = f.name; os.environ["WEAPON_CONFIDENCE"] = "0.7"; os.environ["WEAPON_MIN_HITS"] = "3"
s = CW.WeaponSettings.from_env()
assert s.enabled and s.model == f.name and s.confidence == 0.7 and s.min_hits == 3 and s.tiles is False
assert s.second_look is False and (s.frame_interval, s.max_missed) == (3, 10)
os.environ["WEAPON_TILES"] = "on"
os.environ["WEAPON_SECOND_LOOK"] = "on"
t = CW.WeaponSettings.from_env()
assert t.tiles is True and t.second_look is False  # never both
os.environ.pop("WEAPON_TILES")
t = CW.WeaponSettings.from_env()
assert t.second_look is True and (t.frame_interval, t.max_missed) == (6, 5)  # as measured: 5 checks a second, 1 second
os.environ.pop("WEAPON_SECOND_LOOK")
os.environ.pop("WEAPON_DETECTION")
d = CW.WeaponSettings.from_env()
assert not d.enabled and (d.confidence, d.min_hits, d.max_missed) == (0.7, 3, 10)  # tuning without the flag changes nothing

# 2. A weapon event is published, logged and sent to the dashboard without zone or track (it used to raise KeyError).
class Publisher:
    def __init__(s): s.sent = []
    def publish(s, e): s.sent.append(e)
class Worker:
    def __init__(s): s.publisher, s.alerts, s.messages = Publisher(), [], []
    def send(s, topic, msg, reliable): s.messages.append((topic, msg))
cam = CW.Camera.__new__(CW.Camera)
cam.worker, cam.id, cam.opened, cam.current = Worker(), "cam-staging", set(), (1, 1, time.time())
weapon = {"schema_version": "2.0", "event_type": "weapon_detected", "weapon_class": "knife", "detection_score": 0.81, "camera_id": "cam-staging",
          "idempotency_key": "cam-staging:s1:weapon:occurrence-1", "event_id": "e1"}
cam._publish(weapon)
cam._publish({**weapon, "event_id": "e2"})  # same occurrence: joined, not a second alert
assert [e["event_id"] for e in cam.worker.publisher.sent] == ["e1", "e2"] and len(cam.worker.alerts) == 1
assert [m[1]["joined"] for m in cam.worker.messages] == [False, True]
zone = {"schema_version": "1.0", "event_type": "restricted_zone_entry", "zone_id": "z", "track_id": 4, "camera_id": "cam-staging",
        "idempotency_key": "cam-staging:z:s1:4:restricted_zone_entry", "event_id": "e3"}
cam._publish(zone)
assert len(cam.worker.alerts) == 2

# 3. A camera with the flag on gets its own background detector and reports it in the status.
class FakeOnnx:
    def __init__(s, model, confidence, tiles, weak_confidence, second_look): s.model, s.confidence, s.tiles, s.weak, s.twice = model, confidence, tiles, weak_confidence, second_look
    def update(s, img): return []
CW.OnnxWeaponDetector = FakeOnnx
class RW:
    detector = tracker_yaml = None; rule_args = (0.4, 3, 5, 5.0, 30.0, "center"); api = None
    weapons = CW.WeaponSettings(True, "m.onnx", 0.6, 2, 10, 3)
CW.CameraTracker = lambda det, yaml: types.SimpleNamespace(update=lambda img: [], reset=lambda: None)
CW.Camera._run = lambda self: self.stop.wait()
c = CW.Camera(RW(), "cam-staging")
try:
    assert isinstance(c.weapons, CW.BackgroundWeaponDetector) and c.weapons._detector.confidence == 0.6
    assert abs(c.weapons._detector.weak - 0.45) < 1e-9
    assert c.weapons._detector.tiles is False  # only with WEAPON_TILES=on
    assert c.weapons._detector.twice is RW.weapons.second_look
finally:
    c.close()
RW.weapons = CW.WeaponSettings(False, "m.onnx", 0.6, 2, 10, 3)
c = CW.Camera(RW(), "cam-2")
try:
    assert c.weapons is None
finally:
    c.close()
os.unlink(f.name)
print("cloud worker weapon checks: ok")
