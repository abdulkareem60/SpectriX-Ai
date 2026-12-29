# Live monitoring: phone and laptop cameras → LiveKit → one Modal GPU

Built from the Phase 0 trial (`research_notes/phase0-livekit`) for the staging dashboard.

```
browser camera ──video──▶ LiveKit Cloud ──▶ viewers (dashboard "Live cameras")
                                     └──▶ GPU worker on Modal (YOLO + ByteTrack + zone rule)
                                              ├── boxes / status / alerts ──▶ LiveKit (only this sender is accepted)
                                              └── alerts, snapshots, preview ──▶ staging API (session token) ──▶ that browser's incidents
```

Monitoring is private to the browser profile that starts it (see `docs/proposals/member-accounts.md`). The browser
asks the API (`/v1/live/*`); the API checks the sign-in and the browser key, then calls this runner's `/internal/*`
with `LIVE_RUNNER_KEY`. Each browser has its own LiveKit room (`spx-<hash of its owner>`), and each session's GPU
worker sends to the API with that session's own ingest token, which stops working a minute after the session ends.

| File | Purpose |
|---|---|
| `app.py` | Modal app `spectrix-live`: the runner (`/internal/state`, `/internal/start`, `/internal/stop`, `/internal/join`, for the API only; `/api/time` for browsers) and the GPU `monitor` |
| `session.py` | One session at a time (owned by one browser), its limits (60 min per session, 2 min without a camera, 3 h a day, 45 s LiveKit outage), join passes and camera identities |
| `cloud_worker.py` | Worker for every camera in the room; reuses `worker/nigah_worker` (pipeline, rule, zone sync, uploaders) |
| `test_session.py` | Session, reconnect and identity checks: `python live/test_session.py` |
| `lab_api.py`, `lab_api_tests.py` | Lab on Modal: LiveKit server + recorded camera + GPU worker + a copy of the API (memory storage) |

Rules carried over from Phase 0
- **Only the worker sends data.** Passes for people have no data permission, so LiveKit itself drops a forged alert; the page also ignores data from anyone but `monitor`.
- **Sign-in and privacy.** The API checks the Firebase ID token, the `role` claim and the browser key before it calls the runner. A browser can start, stop and join only its own session and room; while another browser's session holds the GPU it sees only "No GPU is free right now".
- **Device IDs.** A device sends as a dashboard camera with identity `<camera_id>.b-<device>`; the device part is kept in the browser's localStorage. One camera can be sent by one device at a time in a room. Passes last 10 minutes (an open connection keeps working).
- **Zones and incidents** belong to the camera ID within the browser's own data. The worker reads the zones saved in the dashboard (polled every 60 s) and sends each genuine zone entry to `POST /v1/events` with its snapshot, so it appears in the incident history.
- **GPU lifecycle.** One GPU (two browsers pressing Start get one session; the other sees "busy"). It stops by itself after 2 minutes without a camera, after 60 minutes, at 3 GPU hours a day, or after 45 s without LiveKit; a shorter LiveKit drop does not stop it.
- **Re-entry cooldown.** Every person gets their own incident and notification, also when two enter together or seconds apart. Only the same tracked person coming back within 30 s is added to their own incident ("3 entries") without a second notification. After 30 s, a zone edit or a camera break of more than 5 s, the next entry is a new incident. Someone the tracker loses for more than a second can alert twice: it cannot tell them from a new person.

Phones: on the dashboard, **Add a phone** shows a QR code and a one-time code. The phone opens `/camera`, confirms, and
its new browser key joins the laptop's monitoring (same room; see the addendum in `docs/proposals/member-accounts.md`).
Each camera has one **Start monitoring**: the website turns the camera on, checks that pictures arrive and that the
published video's frames are leaving the device, and only then starts the GPU session if none is running. The dashboard
can stop a phone's camera: the API counts stop requests per camera (`POST /v1/live/cameras/stop`, kept in API memory)
and the phone, which reads them with its 3 s state check, stops itself and says so. Data in the room stays
monitor-only.

Cameras: `CAMERAS` in `app.py` must match `NEXT_PUBLIC_LIVE_CAMERAS` on the website (`id|Name|Area,...`).

Deploy and test (from the repository root, with Modal signed in):

```sh
export MODAL_PYTHON=<python with modal> SPECTRIX_YOLO_WEIGHTS=<path to yolo26s.pt>
# Optional, Registered People: a folder with the YuNet and SFace ONNX files, shipped to /models/faces.
# Unset: the GPU worker never looks for faces (the API's FACE_MODEL_DIR must hold the same two files).
export SPECTRIX_FACE_MODEL_DIR=<folder>
python live/test_session.py
LAB_SAMPLES=<folder with vtest.avi> sh live/run.sh run live/lab_api.py   # a few cents of Modal credit
sh live/run.sh deploy live/app.py
```

Modal secrets: `custom-secret` (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`) and `spectrix-live-api`
(`NIGAHSENSE_API_URL`, `LIVE_RUNNER_KEY`: the same value as the API's). `NIGAHSENSE_WORKER_KEY` is no longer used here.
Never commit their values.

API settings (Render): `LIVE_RUNNER_URL` = the `web` URL printed by the deploy, `LIVE_RUNNER_KEY`.
Website settings (Vercel, staging project only): `NEXT_PUBLIC_LIVE_CONTROL_URL` = the same `web` URL (the page reads
only its clock there), and `NEXT_PUBLIC_LIVE_CAMERAS`. Without `NEXT_PUBLIC_LIVE_CONTROL_URL` the dashboard hides live monitoring.
