"""A test camera: plays a clip at its own speed into a LiveKit room. Frame k of the clip carries frame_id k+1."""
import argparse, asyncio, time
import cv2, numpy as np
from livekit import rtc

ap = argparse.ArgumentParser()
for x in ("--url", "--token", "--clip"): ap.add_argument(x, required=True)
ap.add_argument("--kbps", type=int, default=1500); ap.add_argument("--fps", type=float, default=0)
ap.add_argument("--seconds", type=float, default=0); ap.add_argument("--warm", type=float, default=8)
a = ap.parse_args()


async def main():
    cap = cv2.VideoCapture(a.clip); fps = a.fps or cap.get(cv2.CAP_PROP_FPS); frames = []
    while True:
        ok, im = cap.read()
        if not ok: break
        frames.append(cv2.cvtColor(im, cv2.COLOR_BGR2YUV_I420).tobytes()); h, w = im.shape[:2]
    room = rtc.Room(); await room.connect(a.url, a.token)
    src = rtc.VideoSource(w, h); track = rtc.LocalVideoTrack.create_video_track("camera", src)
    F = rtc.FrameMetadataFeature
    await room.local_participant.publish_track(track, rtc.TrackPublishOptions(
        source=rtc.TrackSource.SOURCE_CAMERA, simulcast=False, video_codec=rtc.VideoCodec.VP8,
        video_encoding=rtc.VideoEncoding(max_bitrate=a.kbps * 1000, max_framerate=max(fps, 10)),
        frame_metadata_features=[F.FMF_USER_TIMESTAMP, F.FMF_FRAME_ID]))
    total = int(a.seconds * fps) if a.seconds else len(frames)
    warm = int(a.warm * fps); t0 = time.perf_counter()
    for i in range(warm + total):  # warm-up repeats the first frame while the connection reaches full quality
        k = max(0, i - warm) % len(frames)
        d = t0 + i / fps - time.perf_counter()
        if d > 0: await asyncio.sleep(d)
        us = time.time_ns() // 1000
        src.capture_frame(rtc.VideoFrame(w, h, rtc.VideoBufferType.I420, frames[k]), timestamp_us=us, metadata=rtc.FrameMetadata(user_timestamp=us, frame_id=k + 1))
    await asyncio.sleep(1.5); await room.disconnect()

asyncio.run(main())
