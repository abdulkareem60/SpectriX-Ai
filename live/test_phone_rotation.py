"""python test_phone_rotation.py: a phone that sends its picture lying on its side is analysed upright.

Without Modal, a GPU or a network. Uses the real `livekit` package for the last check when it is installed."""
import asyncio, sys, threading, types
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
sys.path[:0] = [str(HERE), str(HERE.parent / "worker")]
try:
    from livekit import rtc
    REAL = True
except ImportError:
    REAL = False
    rtc = types.SimpleNamespace(VideoFrame=object, VideoFrameEvent=object, Room=object, VideoStream=object, VideoBufferType=types.SimpleNamespace(I420=5, RGB24=1))
    lk = types.ModuleType("livekit"); lk.rtc = rtc
    sys.modules["livekit"], sys.modules["livekit.rtc"] = lk, rtc

import cloud_worker as CW  # noqa: E402

W, H = 64, 36
luma = np.full((H, W), 60, np.uint8); luma[:10, :20] = 220  # bright top left corner: shows every wrong turn
SCENE = luma


def i420(y): return y.tobytes() + bytes([128]) * (y.size // 2)
def corner(img):  # which corner of the picture is the bright one
    g = img[..., 0].astype(int); h, w = g.shape
    return max((g[:h // 5, :w // 5].mean(), "top left"), (g[:h // 5, -w // 5:].mean(), "top right"), (g[-h // 5:, :w // 5].mean(), "bottom left"), (g[-h // 5:, -w // 5:].mean(), "bottom right"))[1]
def camera():  # only what put() and frames() use
    c = object.__new__(CW.Camera)
    c.id, c.cond, c.newest, c.stop, c.received, c.unlabelled = "cam", threading.Condition(), None, threading.Event(), 0, 0
    c.size, c.rotation, c.rule, c.worker = (0, 0), 0, types.SimpleNamespace(track_gap_seconds=5.0), types.SimpleNamespace(max_fps=1000.0)
    return c


# The scene as a phone sends it: turned the other way, with a note how far to turn it back (clockwise, in steps of 90).
cam = camera(); got = cam.frames()
for rotation in (0, 1, 2, 3, 0):
    sent = np.rot90(SCENE, rotation)  # counter-clockwise
    fr = types.SimpleNamespace(width=sent.shape[1], height=sent.shape[0], data=i420(sent))
    cam.put(types.SimpleNamespace(frame=fr, metadata=None, rotation=rotation))
    f = next(got)
    assert f.image.shape == (H, W, 3) and corner(f.image) == "top left", (rotation, f.image.shape, corner(f.image))
    assert cam.size == (W, H) and cam.rotation == rotation * 90 and not f.restarted
plain = CW.to_bgr(types.SimpleNamespace(width=W, height=H, data=i420(SCENE)))
assert CW.upright(plain, 0) is plain  # a laptop camera: nothing is copied or changed


# The summary for comparing cameras: at most once in 5 seconds.
import logging  # noqa: E402
lines = []; h = logging.Handler(); h.emit = lambda r: lines.append(r.getMessage()); CW.log.addHandler(h); CW.log.setLevel(logging.INFO)
c = camera(); c.noted, c.received, c.analysed, c.size, c.rotation = (100.0, 0, 0), 150, 75, (720, 1280), 90
who = [{"track_id": 7, "score": 0.876, "box": (0.1, 0.2, 0.3, 0.4), "in_zone": True}]
c._note(104.0, who); assert lines == []
c._note(105.0, who); c._note(106.0, who)
assert len(lines) == 1 and "720x1280 turned 90, received 30.0 and analysed 15.0" in lines[0] and "'score': 0.88" in lines[0], lines


async def through_livekit():
    """The same through LiveKit's own video stream, which must still pass the note on and leave the pixels alone."""
    src = rtc.VideoSource(H * 4, W * 4); track = rtc.LocalVideoTrack.create_video_track("phone", src)
    stream = rtc.VideoStream.from_track(track=track, format=rtc.VideoBufferType.I420, capacity=1)
    sent = np.rot90(np.kron(SCENE, np.ones((4, 4), np.uint8)), 1)
    frame = rtc.VideoFrame(sent.shape[1], sent.shape[0], rtc.VideoBufferType.I420, i420(sent))

    async def send():
        for _ in range(40): src.capture_frame(frame, rotation=rtc.VideoRotation.VIDEO_ROTATION_90); await asyncio.sleep(0.03)
    t = asyncio.ensure_future(send()); ev = await asyncio.wait_for(stream.__anext__(), 10)
    c = camera(); c.put(ev); f = next(c.frames())
    assert f.image.shape[:2] == (H * 4, W * 4) and corner(f.image) == "top left" and c.rotation == 90
    await t; await stream.aclose()

if REAL:
    asyncio.run(asyncio.wait_for(through_livekit(), 30))
print("phone rotation ok" + ("" if REAL else " (livekit not installed: its own stream not checked)"))
