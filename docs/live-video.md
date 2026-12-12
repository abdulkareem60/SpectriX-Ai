# Live video, boxes and alerts

The video and the detection run separately, so slow detection never slows the picture.

| Part | Path |
|---|---|
| Video | camera → MediaMTX relay → browser (WebRTC/WHEP). The address comes from the API setting `CAMERA_LIVE_URLS` |
| Boxes | relay → worker (newest frame only) → API → dashboard (`GET /v1/stream`). Not stored |
| Alerts | worker → API → the same stream, as soon as the incident is stored. The analysed frame follows as evidence |

## Who sees the live video

The relay listens on `127.0.0.1` only, so **live video plays only in a browser on the computer that runs the relay**. Other people get the camera preview (about one picture per second); their incidents still arrive live. Chrome may ask to allow access to devices on the local network; allow it for live video. Showing live video to other computers needs a relay with HTTPS and access control, which does not exist yet.

## How boxes are matched to the picture

Each analysed frame carries the time the worker received it, and the browser knows when it received each video frame. Equal times mean the same picture, so both must read the same relay and share a clock (the same computer).

- **Offset:** the worker gets a frame about 40 ms after the browser (`DEFAULT_OFFSET_MS`, measured 2026-12-12 with a frame-numbered clip). The worker decodes with one thread, because OpenCV's default four added about 100 ms. `?overlayOffsetMs=` overrides the offset for tests.
- **Boxes aligned** (default) delays the video until the boxes for that picture have arrived. **Lowest delay** does not wait, and moves boxes along their last direction for at most 0.4 s.
- Older boxes are hidden, never left on screen. Alerts never come from these boxes.

`?measure=1` records frame, box and alert times in `window.__spectrix`.

## Detection on a Modal T4 GPU (optional)

`[detector] backend = "modal"` runs only the person detection on a T4. The worker, tracking, zone rule and alerts stay on the camera laptop; Render and Vercel never talk to Modal. **Camera frames are sent to Modal, and it uses Modal credit.**

1. `.venv\Scripts\python -m pip install -r requirements-modal.txt`
2. `.venv\Scripts\python -m modal setup` (signs in; the token stays in your user folder, never in the repository)
3. Turn on the `[detector]` block in your copy of `config/staging.example.toml`.

Limits: one GPU container, stopped 60 s after the last frame, and the worker ends the session after `remote_max_minutes`. After killing the worker instead of stopping it with `Ctrl+C`, check `modal app list` and stop anything left with `modal app stop <id>`.

## Known limits (measured 2026-12-12 with a laptop webcam and a T4)

- The trip to the GPU takes about 0.25 s, so aligned video runs about 0.4 s late.
- Detection sometimes pauses for more than 0.5 s (longest 1.7 s).
- When the camera drops to about 17 fps, the video delay can collapse and boxes are then estimated or hidden. Not fixed yet.
- Missed and duplicate alerts were measured on recorded clips only, not yet with people walking in front of the live camera.
