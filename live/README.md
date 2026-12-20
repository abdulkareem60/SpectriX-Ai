# Live monitoring: phone and laptop cameras → LiveKit → one Modal GPU

Built from the Phase 0 trial (`research_notes/phase0-livekit`) for the staging dashboard.

```
browser camera ──video──▶ LiveKit Cloud ──▶ viewers (dashboard "Live cameras")
                                     └──▶ GPU worker on Modal (YOLO + ByteTrack + zone rule)
                                              ├── boxes / status / alerts ──▶ LiveKit (only this sender is accepted)
                                              └── alerts, snapshots, preview ──▶ staging API (worker key) ──▶ incident history
```

| File | Purpose |
|---|---|
| `app.py` | Modal app `spectrix-live`: the control service (`/api/join`, `/api/state`, `/api/start`, `/api/stop`) and the GPU `monitor` |
| `session.py` | One shared session, its limits (60 min per session, 2 min without a camera, 3 h a day, 45 s LiveKit outage), join passes and camera identities |
| `cloud_worker.py` | Worker for every camera in the room; reuses `worker/nigah_worker` (pipeline, rule, zone sync, uploaders) |
| `test_session.py` | Session, reconnect and identity checks: `python live/test_session.py` |
| `lab_api.py`, `lab_api_tests.py` | Lab on Modal: LiveKit server + recorded camera + GPU worker + a copy of the API (memory storage) |

Rules carried over from Phase 0
- **Only the worker sends data.** Passes for people have no data permission, so LiveKit itself drops a forged alert; the page also ignores data from anyone but `monitor`.
- **Sign-in.** The control service checks the Firebase ID token and the `role` claim (operator, supervisor, admin), the same as the API. Any of these roles can start or stop monitoring.
- **Device IDs.** A device sends as a dashboard camera with identity `<camera_id>.<user>-<device>`; the device part is kept in the browser's localStorage. One camera can be sent by one device at a time.
- **Zones and incidents** belong to the camera ID. The worker reads the zones saved in the dashboard (polled every 60 s) and sends each genuine zone entry to `POST /v1/events` with its snapshot, so it appears in the incident history.
- **GPU lifecycle.** Start is shared (two people pressing it get one GPU). It stops by itself after 2 minutes without a camera, after 60 minutes, at 3 GPU hours a day, or after 45 s without LiveKit; a shorter LiveKit drop does not stop it.
- **Re-entry cooldown.** Anyone entering the same zone within 30 s of an alert is added to that incident ("3 entries") without a second notification. After 30 s, a zone edit or a camera break of more than 5 s, the next entry is a new incident.

Cameras: `CAMERAS` in `app.py` must match `NEXT_PUBLIC_LIVE_CAMERAS` on the website (`id|Name|Area,...`).

Deploy and test (from the repository root, with Modal signed in):

```sh
export MODAL_PYTHON=<python with modal> SPECTRIX_YOLO_WEIGHTS=<path to yolo26s.pt>
python live/test_session.py
LAB_SAMPLES=<folder with vtest.avi> sh live/run.sh run live/lab_api.py   # a few cents of Modal credit
sh live/run.sh deploy live/app.py
```

Modal secrets: `custom-secret` (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`) and `spectrix-live-api`
(`NIGAHSENSE_API_URL`, `NIGAHSENSE_WORKER_KEY`, one of the API's `WORKER_API_KEYS`). Never commit their values.

Website settings (Vercel, staging project only): `NEXT_PUBLIC_LIVE_CONTROL_URL` = the `web` URL printed by the deploy,
and `NEXT_PUBLIC_LIVE_CAMERAS`. Without `NEXT_PUBLIC_LIVE_CONTROL_URL` the dashboard hides live monitoring.
