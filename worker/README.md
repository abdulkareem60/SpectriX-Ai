# Vision worker

Reads video, finds and tracks people, and sends one `restricted_zone_entry` event to the API when a person enters a configured zone.

```text
video source ─► person tracker ─► restricted-zone rule ─► event publisher ─► POST /v1/events
(sources.py)    (detection.py)     (rules.py, zones.py)    (events.py, publisher.py)
```

`pipeline.py` connects these parts and `__main__.py` is the command line. Each part only talks to its neighbour through a small data type (`Frame`, `TrackedPerson`, `ZoneEntry`, event dict), so one part can change without rewriting the others.

## Setup (Windows, from `worker/`)

```powershell
py -3.14 -m venv .venv
.venv\Scripts\python -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.15.0
.venv\Scripts\python -m pip install -r requirements-dev.txt
Copy-Item .env.example .env
```

On macOS/Linux, use `python3.14` and `.venv/bin/python`. With an NVIDIA GPU, install the CUDA build of `torch==2.15.0` instead of the CPU one, and set `device = "0"` in the config.

Edit `worker/.env` and set `NIGAHSENSE_WORKER_KEY` to the **same** value as `WORKER_API_KEYS` in `backend/.env`.

**Test video.** Videos are never committed. The milestone uses OpenCV's sample pedestrian clip (Apache-2.0, 8 MB):

```powershell
New-Item -ItemType Directory -Force samples
curl.exe -L -o samples/vtest.avi https://raw.githubusercontent.com/opencv/opencv/4.x/samples/data/vtest.avi
```

**Model weights** (`models/yolo26s.pt`, 20 MB) download automatically on the first run. They are never committed.

## Run the full flow locally

You need three terminals. Each command block below says which folder to run it from.

1. **Emulators**, from the repo root (needs Java 21+):
   ```powershell
   npx firebase-tools@15 emulators:start --only firestore,auth --project demo-nigahsense
   ```
2. **API**, from `backend/` (see the root README for `backend/.env`):
   ```powershell
   .venv\Scripts\python -m uvicorn app.main:app --port 8000
   ```
3. **Worker**, from `worker/`:
   ```powershell
   .venv\Scripts\python -m nigah_worker --config config/worker.example.toml --annotated runtime/annotated.mp4
   ```

On the sample video this sends 2 events, one per person, at about 53 s into the clip. Each one prints `API 201 ... "outcome": "created"`. Open the emulator UI at http://127.0.0.1:4000/firestore to see the `incidents` documents.

### Useful options

| Option | Effect |
|---|---|
| `--show` | Live window with zones, boxes and track IDs (press `q` to stop) |
| `--annotated runtime/x.mp4` | Save a review video with the same drawings |
| `--dry-run` | Detect and log events, but send nothing (no API needed) |
| `--no-realtime` | Process a file as fast as the CPU allows instead of at video speed |
| `--video path.mp4` | Use another file |
| `--webcam-index 0` | Use a local webcam |
| `--source rtsp` | Use the RTSP URL in `NIGAHSENSE_RTSP_URL` |
| `--max-frames N` | Stop after N frames |
| `--no-preview` | Don't send the camera preview, even if `[preview] enabled = true` |

**What you can see:** the console logs each entry and each API reply. `runtime/events.jsonl` records every event and API result. `runtime/outbox.jsonl` holds events that could not be delivered yet.

### Behaviour on problems

| Situation | What happens |
|---|---|
| Video path wrong or file unreadable | Clear error message, exit code 2 |
| End of video | Stops normally (or loops with `loop = true`) |
| API down or slow (connection error, timeout, 429, 5xx) | Retries with backoff using the **same** `event_id`. After `NIGAHSENSE_MAX_SEND_ATTEMPTS`, or at shutdown, the event is saved to the outbox and re-sent on the next start |
| API rejects an event (401, 409, 422) | Not retried. Logged and kept in the outbox, marked `retryable: false`, for someone to inspect |
| Webcam/RTSP drops | Reconnects with exponential backoff (1 s doubling to 30 s), forever unless `max_reconnect_attempts` is set |
| Ctrl+C | Finishes the frame, gives queued events up to 15 s to send, and saves the rest to the outbox. A second Ctrl+C exits immediately |
| Annotated video (`--annotated x.mp4`) | Written as `x.partial.mp4` and renamed to `x.mp4` only when the worker stops normally (end of video, `q`, Ctrl+C), because an MP4 becomes playable only once it is finalized. If the worker is killed or its window closed, only the unplayable `x.partial.mp4` remains: rerun to get the video. Codec is H.264 on Windows (Media Foundation) and MPEG-4 Part 2 elsewhere |
| Camera preview upload fails or is slow | Logged (at most every 30 s) and skipped; detection and alerts carry on. Only the newest frame is ever waiting, so nothing piles up |

## Camera preview on the dashboard

With `[preview] enabled = true`, the worker sends a small JPEG of the frames it analyses to the API about once per second. The JPEG includes the zone outline, person boxes and track IDs. The dashboard's "Camera preview" tile shows it to signed-in operators.

```toml
[preview]
enabled = true          # off by default: it sends camera images to the API
interval_seconds = 1.0  # 0.2 - 60
max_width = 640         # frames are scaled down to this width
jpeg_quality = 70       # 30 - 95
```

- **Never blocks detection.** The pipeline hands over a frame and moves on. A separate thread encodes and uploads it (`PUT /v1/worker/cameras/{camera_id}/preview`, worker key). If an upload is still running, the waiting frame is replaced, not queued.
- **Same camera ID as the incidents.** The preview is keyed by `[camera] id`, the same value as `camera_id` in every event. Set the dashboard's `NEXT_PUBLIC_PREVIEW_CAMERA_ID` to the same value.
- **What reaches the API:** only the finished JPEG. The camera URL and any password stay in the worker's environment.
- The API keeps only the latest frame per camera, in memory. It is not stored in Firestore and is gone when the API restarts.
- `--dry-run` or `--no-preview` turns it off for that run. The run ends with `Camera preview: N sent, N failed, N skipped while busy`.

## Using a laptop webcam or a phone as the camera

### Laptop webcam

1. Create `runtime/webcam.toml` (the `runtime/` folder is Git-ignored), starting from `config/worker.example.toml`, with:
   ```toml
   [camera]
   id = "cam-laptop"

   [source]
   type = "webcam"
   device_index = 0

   [[zones]]
   id = "zone-desk-right"
   name = "Restricted: right half of the view"
   points = [[0.50, 0.00], [1.00, 0.00], [1.00, 1.00], [0.50, 1.00]]

   [rule]
   anchor = "center"   # a webcam rarely sees feet; use the middle of the person's box

   [preview]
   enabled = true
   ```
2. Check the camera opens without the API: `.venv\Scripts\python -m nigah_worker --config runtime\webcam.toml --show --dry-run --max-frames 300`. You should see `Opened webcam 0`.
3. Run it for real (API running, key in `worker/.env`): `.venv\Scripts\python -m nigah_worker --config runtime\webcam.toml`.

If the webcam doesn't open, close other apps using it (Teams, Zoom, Camera), or try `device_index = 1`. On a laptop CPU, expect about 1-2 processed frames per second with `yolo26s`. That is enough for entries, which need 3 frames inside the zone.

### Phone as a second webcam (simplest; Android or iPhone)

1. Install **DroidCam** or **Iriun Webcam** on the phone and its Windows client on the laptop. Both must be on the same Wi-Fi.
2. Start the phone app, then the Windows client. The phone now appears to Windows as another webcam.
3. In the worker config, use `type = "webcam"` and `device_index = 1` (try `2` if 1 is not the phone), with a different camera ID, for example `id = "cam-phone"`.
4. Set `NEXT_PUBLIC_PREVIEW_CAMERA_ID=cam-phone` in `frontend/.env.local` and restart the dashboard.

### Phone as a network camera (Android, no Windows client)

1. Install **IP Webcam** on the phone and tap **Start server**. The app shows the phone's address, for example `http://192.168.1.23:8080`.
2. Find the stream URL the app lists. For RTSP it is usually `rtsp://192.168.1.23:8080/h264_ulaw.sdp`; check the app's help screen for the exact path.
3. Use `type = "rtsp"` in the config and put the URL in the **PowerShell session**, not in a file:
   ```powershell
   $env:NIGAHSENSE_RTSP_URL = "rtsp://192.168.1.23:8080/h264_ulaw.sdp"
   .venv\Scripts\python -m nigah_worker --config runtime\phone.toml --show --dry-run --max-frames 300
   ```
   A URL set only in `worker/.env` is currently **not** read for RTSP (known issue). The log shows the address with any password removed.

The stream address never goes to the API or the dashboard; only the JPEG preview does.

## Zones

```toml
[[zones]]
id = "zone-south-lawn"          # lowercase, matches the API's zone_id rule
name = "Restricted: south lawn"
points = [[0.00, 0.50], [0.42, 0.63], [0.56, 1.00], [0.00, 1.00]]
```

- `points` are polygon corners as `[x, y]`, **normalised** to the frame. `x` runs from 0 (left edge) to 1 (right edge), and `y` from 0 (top edge) to 1 (bottom edge). The same zone works at any resolution.
- Give at least 3 points, in order around the shape (either direction). Concave shapes work.
- A person is inside when the **bottom centre of their box** (their feet) is inside the polygon. Use `anchor = "center"` for top-down cameras.
- To find coordinates: take a pixel position from a frame and divide by the frame width and height. For example, (336, 363) on a 768×576 frame → [0.44, 0.63].

### Zones from the API

Set `zones_source = "api"` under `[camera]` and the worker takes its zones from the zone API instead of `[[zones]]` (which it then ignores):

```toml
[camera]
id = "cam-demo-plaza"
zones_source = "api"
zone_poll_seconds = 10
```

- **At start**, the worker fetches `GET /v1/worker/cameras/{camera_id}/zones` using `NIGAHSENSE_WORKER_KEY`, and uses the **enabled** zones.
- **While running**, it checks every `zone_poll_seconds`. When a zone's version or enabled flag changes, it switches between two frames, with no restart:
  - a zone whose shape is unchanged keeps its state, so nobody is alerted twice;
  - in a changed zone, people already inside count as new entries and alert after `confirm_frames`.
- **If the API is down at start**, it uses the last zones it received (`[output] zones_cache`, default `runtime/zones-cache.json`). With no API and no saved copy it **stops with a clear error**; it never runs silently without zones. If a later check fails, it keeps its current zones.
- **No enabled zones** is allowed (for example, every zone disabled), but logged as a warning: nothing will alert.
- **Frame-size check:** a warning appears if the analysed frame size differs from the frame a zone was drawn on (`reference_frame`). A different shape usually means the zone is misaligned.

Save zones with `PUT /v1/cameras/{camera_id}/zones/{zone_id}` (supervisor or admin; see [contracts/README.md](../contracts/README.md#zone-endpoints)). The event payload is unchanged; recording the zone version on incidents is a planned contract change.

### Shared staging

To run a worker against the team's shared staging API instead of your own, copy `config/staging.example.toml` to `runtime/staging.toml` and set `NIGAHSENSE_API_URL`, your own `NIGAHSENSE_WORKER_KEY` and `NIGAHSENSE_REQUEST_TIMEOUT_SECONDS=70` in `worker/.env`. It uses camera `cam-staging` and `zones_source = "api"`. **Save the starter zone first** (`backend/scripts/put_staging_zone.py`): a worker that starts with no zones saved never alerts, and with the default 10 s timeout it can fail to load zones while the free API host is waking up. The full steps are in [docs/staging.md](../docs/staging.md).

## Alert rule (`[rule]`)

| Setting | Default | Meaning |
|---|---|---|
| `confirm_frames` | 3 | Feet inside for this many processed frames before it counts as an entry |
| `min_score` | 0.40 | Frames with lower detector confidence do not count |
| `exit_frames` | 5 | Frames outside before the person counts as having left |
| `track_gap_seconds` | 5 | Track forgotten after being unseen this long. Shorter gaps do not re-alert |
| `reentry_cooldown_seconds` | 30 | The same tracked person re-entering the zone sooner than this after their alert joins their incident and does not alert again |

A person standing in the zone produces **one** event, not one per frame.

**Different people:** every person opens an incident of their own, also when two enter together or seconds apart.

**Repeated entries:** the same track coming back within `reentry_cooldown_seconds` of the entry that opened its incident joins it. The API counts it (`event_count`) and sends no second notification. The window is never extended, so somebody who keeps going in and out alerts once per window. A new track number that appears inside the zone where one track vanished less than a second before also joins that incident, unless both are then seen together.

**Known limit:** the rule cannot tell that any other *new* track ID is the same person, so somebody who is lost for longer raises a second alert. That is the safe mistake in a restricted area. Tracking quality, not the rule, is where this is improved.

## Evaluate accuracy (no API or Firestore needed)

`nigah_worker/evaluation.py` runs detection once, caches every person box, then replays the cache through any tracker setting plus the real zone rule and scores the result against a hand-checked ground-truth file. Run it from `worker/`:

```powershell
# 1. Detector pass, once per video/model/size (a few minutes on CPU). Cache goes to runtime/eval/
.venv\Scripts\python -m nigah_worker.evaluation detect --video samples/vtest.avi --model models/yolo26s.pt

# 2. Tracker + zone rule + score (seconds). Add --dump file.jsonl for per-frame tracks, feet, zone decisions and alerts
.venv\Scripts\python -m nigah_worker.evaluation run --video samples/vtest.avi --model models/yolo26s.pt `
    --tracker config/trackers/bytetrack-nigah.yaml --truth eval/ground_truth/vtest.json
```

Options: `--set key=value` overrides one tracker setting, `--det-conf` sets the detector threshold passed to the tracker, `--stride N` processes every Nth frame, `--imgsz` sets the detector input size, and `--live` runs the model per frame (needed for ReID trackers).

**Output.**
- `correct`, `missed`: entries found and not found.
- `duplicates`: extra alerts for a person already alerted.
- `false_alerts`: alerts for nobody, or for someone who never entered.
- `id_switches`: track ID changes along each person's path.
- `ignored_ambiguous`: alerts for people marked ambiguous, which are not scored.

**Ground truth** (`eval/ground_truth/*.json`): one entry per person, with `enters_zone` (`true`, `false` or `"ambiguous"`), `enter_frame`, and `keyframes` as `[frame, feet_x, feet_y]` in pixels. A person counts as entered when their feet are at least 12 px inside the polygon for at least 3 frames; shallower is ambiguous. Positions come from detector boxes that were checked by eye, and frames where identity is unclear (people overlapping, half out of frame) are left out. Both files say how they were made.

**Second test clip** (dense crowd, same camera; CC BY-NC-SA 3.0, non-commercial research use):
```powershell
curl.exe -L -o samples/PETS09-S2L2-raw.webm https://motchallenge.net/sequenceVideos/PETS09-S2L2-raw.webm
```

### Measured results (2026-11-14, south-lawn zone, CPU)

| Setup | vtest.avi (2 true entries) | PETS09-S2L2 (4 true + 1 ambiguous) | Worker speed |
|---|---|---|---|
| Before: `yolo26n` + stock ByteTrack | 2 correct, **1 duplicate**, 2 ID switches | 4 correct, 0 extra, 0 switches | 7.9 fps |
| **Now: `yolo26s` + `bytetrack-nigah.yaml`** | **2 correct, 0 duplicates, 0 ID switches** | 4 correct, 0 extra, 0 switches | 2.9–3.3 fps |

What was tried and did **not** remove the duplicate:
- `yolo26n` with ByteTrack at detector confidence 0.10–0.35, `track_buffer` 60 or 90, `match_thresh` 0.9, or `fuse_score` off;
- BoT-SORT (with and without ReID), OC-SORT, FastTracker and TrackTrack;
- `yolo26n` at 960 px.

`yolo26s` with stock ByteTrack fixed 640 px and 480 px but **not 512 px**. Adding `fuse_score: False` fixed all three sizes. Processing every second frame (`frame_stride = 2`) brought duplicates back with both models.

**Limits of this evidence.** It rests on 2 short clips from one camera and one occlusion that caused the failure, with 6 people scored in total. It shows that this failure is fixed and nothing broke on the second clip. It does **not** prove general accuracy.

### Hand close to the lens (2026-12-27, YOLO26s at 640 px, CPU)

On the real-phone test, both Camera 2 incidents were a hand held close to the lens, detected as a person at 0.85 and 0.92. The boxes covered 70% and 45% of the frame. The live worker's anchor is the box centre, which landed just inside the zone. Re-running YOLO26s on the two snapshots gave 0.79 and 0.88. Confidence cannot separate these hands from real close-up people (`zidane.jpg` scores 0.90–0.93), so a higher threshold does not fix it.

How it was measured:
- **Negatives:** each hand snapshot moved slightly for 3 s, which is **simulated motion, not a real hand video**.
- **Positives:**
  - 3 real warehouse clips from above;
  - one corridor crossing;
  - `zidane.jpg` (two people, cut off by the bottom edge, like at a webcam);
  - the same image shifted so one person is cut off by the right edge.
- Every clip ran through the real tracker and rule at live settings.
- Each clip used a drawn zone, and again a zone covering the whole frame. A rule that only moves the anchor point can hide the problem in one zone and not another.
- Every warehouse alert was checked by eye: all were real people.

Alerts that opened an incident (drawn zone / whole-frame zone):

| Rule | Hand 1 | Hand 2 | Close people (2) | Close, side-cut (2) | Corridor (1) | Warehouse clips |
|---|---|---|---|---|---|---|
| Before: centre, 3 frames | 1 / 1 | 1 / 1 | 2 / 2 | 1 / 2 | 1 / 1 | 3, 3, 3 / 3, 3, 4 |
| Feet anchor | 0 / **1** | 0 / **1** | **0** / 2 | **0** / 2 | 1 / 1 | same |
| Centre + 0.5 s inside | 0 / **1** | 0 / **1** | 2 / 2 | 1 / 2 | 1 / 1 | 3, 3, **2** / 3, 3, **3** |
| Box ≤ 40% of the frame | 0 / 0 | 0 / 0 | **1** / **1** | 1 / 2 | 1 / 1 | same |
| **Now: box ≤ 60%, and ≤ 30% when cut by the left or right edge** | **0 / 0** | **0 / 0** | 2 / 2 | 1 / 2 | 1 / 1 | same |

Two results in the table need explaining:
- The feet anchor and the 0.5 s wait only looked like fixes: both hand centres sat on the zone's top edge. With a whole-frame zone, both hands alert again.
- With the chosen rule, the side-cut close person alerted after 2.5 s, once the box came off the edge, instead of at once.

**Limits:**
- Two real negative frames, so other hand or object poses can still alert. In particular, a box of 30–60% that touches no side edge is not caught.
- A person very close to the camera and cut off by a side edge alerts late or not at all.
- The vtest and PETS clips were not on this machine, so the regression fixture stands in for them.
- **No real-phone test with a whole person has been done.**

A person-pose check (shoulders and head visible) would be stronger. It needs a pose model download and has not been tested.

**Speed.** On this laptop's CPU, `yolo26s` runs at about 3 fps, slower than a 7–10 fps camera. With a live camera the worker would fall behind and effectively skip frames, which the evaluation shows causes ID switches. For live use, run on a GPU or a faster CPU, or test `--imgsz 480` (about 5.5 fps, still correct on both clips) before relying on it.

## Event fields

| Field | Source |
|---|---|
| `event_id` | New UUID per event; reused on every retry |
| `idempotency_key` | `<camera_id>:<zone_id>:<session_id>:<track_id>:restricted_zone_entry`. A re-entry after the cooldown adds `.v2`, `.v3` …. The same person entering again within the cooldown reuses their own incident's key; another person never does |
| `session_id` (inside the key) | Set per worker run, because track IDs restart at every run |
| `occurred_at` | UTC time of the confirming frame. For files, the run start time plus the position in the video, never in the future. For live sources, the wall clock |
| `detection_score` | Highest detector confidence during the confirmation frames |
| `evidence` | **Omitted**, because media upload is not built yet. The worker never invents a URL |

## Tests

```powershell
.venv\Scripts\python -m pytest
```

The tests cover:
- polygon geometry;
- the alert rule (no repeat alerts, gaps, cooldown);
- payloads, checked against both the contract schema and the API's own model;
- publisher retries and the outbox;
- video file errors;
- a full pipeline run with a scripted tracker;
- the evaluation scoring;
- face evidence for Registered People (`nigah_worker/faces.py`, fake face models): only the entering person's own face, best samples first, "people too close" and "no face" outcomes, and no face work unless the API says someone is enrolled.

## Registered People: face evidence (`nigah_worker/faces.py`)

Used by the GPU worker (`live/cloud_worker.py`) when the YuNet and SFace ONNX files are shipped. After an entry alert is published, a separate thread looks for up to 4 s at the top of that person's box, every 0.2 s, and sends up to 3 face templates and one face crop to the API, which decides who it was. Faces that could belong to someone next to them are not used. Nothing here can delay an alert: the pipeline only hands over a frame copy every 0.2 s while an entry is pending (measured 2026-12-27: p50 0.03 ms, max 1.6 ms per frame on the pipeline thread). Results on stock clips are in [requirements §9](../docs/requirements.md#9-registered-person-recognition).

`tests/test_tracking_regression.py` replays the **real detector output** around the sample-video occlusion (`tests/fixtures/vtest_occlusion_detections.json`, numbers only, no video) through the real tracker and zone rule. It checks three things: the fixed setup sends one alert per person, the old setup still reproduces the duplicate (so the fixture keeps proving something), and neither change works alone. These tests need Ultralytics and PyTorch; they are skipped with the light `requirements-test.txt` install. CI runs both installs.

## Possible weapons (`OnnxWeaponDetector`, staging flag; **on for staging tests since 2026-12-30**, never production)

Built by Hania (`c86a82c`): a second, independent detector that looks for guns and knives anywhere in the picture and sends a v2 event ([contract](../contracts/vision-event.v2.schema.json)) to `POST /v1/events`. Each occurrence (the same class in about the same place across checks) gets one idempotency key, so one occurrence is one incident. The console shows it as **"Possible gun" / "Possible knife"** with a snapshot and a "Does the snapshot show a weapon?" question; the answer is only recorded (`POST /v1/incidents/{id}/review`), nothing is enforced.

**Model** (owner's choice, [decisions](../docs/decisions.md) P2): `ECE-Software/connect-t1-weapon-fp32`, `model.onnx` at revision `c7a093b53e59ce25abac9d35aa4fc1122915832f` (file last changed in `f62da8f`), 12,268,102 bytes, SHA-256 `d300e36bb5c1939e0ca0717e7523fcee93d8a4cb502ec407e21f596d26935068` (matches the Hugging Face LFS hash). Never in the repo. Input `images [1,3,640,640]`, output `output0 [1,8,8400]`, classes `0 Gun, 1 explosion, 2 grenade, 3 knife` (only 0 and 3 alert). **Licence conflict:** the card says Apache-2.0, but the file's own metadata says Ultralytics 8.4.171, **AGPL-3.0**, trained on a Kaggle dataset `threat-detection-3849` whose licence could not be found. That joins the open AGPL question (O8).

**Measured 2026-12-30 (CPU, this decoder; Open Images V7 test photos, CC BY 2.0, and synthetic or AI-generated clips; no real camera):**

| Setting | Guns found (130 photos) | Knives found (130) | Lookalike photos alerted (126) |
|---|---|---|---|
| 0.35 (card default) | 117 (90%) | 46 (35%) | 33 (26%) |
| 0.50 | 105 (81%) | 34 (26%) | 18 (14%) |
| 0.60 | 89 (68%) | 26 (20%) | 11 (9%) |

Knives: swords 1/20, kitchen knives 0/3; 15 knife photos were called only "gun". Lookalikes most often alerted: baseball bats, tennis rackets, remotes. On synthetic CCTV-like clips (photos small in a 640x360 frame, noise, JPEG; 20 per group) at **0.6 with 2 confirming checks**: guns 14/20, knives 6/20, lookalikes 1/20, about 0.4 s from the weapon appearing, about 1 incident per occurrence. On 107 s of weapon-free AI-generated industry loops (the website clips) the same setting raised **4 false alerts (about 1 every 30 s; 2 were pallet racks in the warehouse clip called "gun")**; 0.35 with no confirmation raised 24. CPU time 145 ms per photo (p50), 200–280 ms per check with 2–3 cameras sharing a laptop CPU.

**One weapon, one incident** (`_WeaponOccurrences`, 2026-12-30). On staging two or three pistols gave 4 to 6 incidents per scene. Three causes, each with a test in `tests/test_weapon_duplicates.py` on the real detector output (`tests/fixtures/weapon_m9_detections.json`, numbers only): the model boxes one gun twice (gun, gun with hand); a fast hand or camera leaves too little overlap between checks; the score dips below 0.6 for a second. Now nested boxes of similar size are one, a near box keeps the occurrence, and a box down to 0.15 below the alert confidence (`weak`) keeps an alerted occurrence going for at most 20 checks. Two weapons in one check stay two, unless one box lies mostly inside another of similar size; a weapon gone for more than 10 checks alerts again. Limit: another gun that takes the same place within about a second (two while weak boxes remain) joins the first incident.

**Threshold and preprocessing compared, 2026-12-30** (new sample, 250 Open Images V7 test photos; right class in the right place; "CCTV size" = the photo 330 px large in a 1280x720 lobby picture; weapon-free = 222 frames, 1 a second, MEVA, website clips and a hand drill):

| Setting | Guns (66), photo / CCTV size | Knives (68), photo / CCTV size | Lookalikes alerted (116), photo / CCTV size | Weapon-free frames with a false box |
|---|---|---|---|---|
| **0.60 (in use)** | 47 / 10 | 15 / 1 | 6 / 0 | 3 |
| 0.50 | 51 / 12 | 19 / 2 | 12 / 2 | 5 |
| 0.35 | 56 / 14 | 25 / 2 | 25 / 6 | 20 |
| 0.60 + tiles | 53 / 32 | 21 / 7 | 16 / 4 | 42 |
| 0.70 + tiles | 50 / 25 | 15 / 6 | 3 / 1 | 7 |

Nothing was changed: every setting that finds more also raises more false alerts on weapon-free video. A pistol the model scores 0.2 to 0.57 (M9 footage, second scene) was still missed: at 0.35 it is found, together with false guns on heads and false knives. `INTER_AREA` and CLAHE did not help. Tiles (`WEAPON_TILES`, off; `SPECTRIX_WEAPON_TILES=on` at deploy) see small guns much better, but a later test on video gave 2 to 6 times as many false alerts, so they stay off. The false knife on a yellow and blue title graphic scores 0.77 to 0.80 over the whole picture: no usable threshold removes it, and 7 real close-up guns also fill 90% of the picture, so whole-picture boxes are not rejected.

**Second look and a larger evaluation, 2026-12-30:** [eval/weapons/README.md](eval/weapons/README.md). The missed M9 was lost by shrinking the picture to 640 px: enlarged, the same pistol scores 0.73 to 0.81. An option that enlarges unsure boxes and checks them again (`WEAPON_SECOND_LOOK`) finds it, but was not proven better on unseen photos, so it is **off**. The model calls phones and wallets in the hand "gun" and misses 7 of 10 knives: that needs a newly trained model, not another setting.

**Not ready for real use.** Before that: test real CCTV footage (with and without weapons), get far fewer false alerts, and settle O8.

Live GPU worker settings (`live/cloud_worker.py`, `WeaponSettings`): the check runs on its own thread on the CPU (`BackgroundWeaponDetector`), on every 3rd analysed frame, newest frame only, so it never delays person tracking or zone alerts (tested: a 0.5 s model does not slow 20 frames of zone alerts). Defaults: confidence 0.6, `min_hits` 2, `max_missed` 10, interval 3.

Turn it on (staging only): `SPECTRIX_WEAPON_MODEL=<path to the file above> sh live/run.sh deploy live/app.py`; the deploy refuses a file with another SHA-256. Turn it off: deploy again without the variable. **Rollback:** an API older than this change cannot read weapon incidents (no zone, no track), so after any weapon incident exists, roll the API back only to this version or later.

Evaluation scripts and media (not committed): `E:\spectrix-eval` (`scripts/`, `manifest.csv` with each photo's licence, author and source).

## Ownership: what Hania can take over next

The detector/tracker boundary is `PersonTracker` in [`nigah_worker/detection.py`](nigah_worker/detection.py):

```python
class PersonTracker(Protocol):
    def update(self, frame: np.ndarray) -> list[TrackedPerson]: ...  # once per frame, in order
    def reset(self) -> None: ...                                       # video restarted / camera reconnected

@dataclass(frozen=True)
class TrackedPerson:
    track_id: int                                   # stable for the same person across frames
    box: tuple[float, float, float, float]          # x1, y1, x2, y2 in pixels of that frame
    score: float                                    # detector confidence 0..1
```

| Hania owns | Change through Abdul Kareem |
|---|---|
| `nigah_worker/detection.py`: model, thresholds, tracker, a better `PersonTracker` | `nigah_worker/sources.py`, `publisher.py`, `events.py`, `pipeline.py`, `__main__.py` |
| `nigah_worker/rules.py` and `zones.py`: rule tuning and new rule logic | `contracts/` (event fields) and the API |
| `[detector]` and `[rule]` defaults in `config/worker.example.toml`, and `config/trackers/` | `[camera]`, `[source]`, `[output]` |
| `nigah_worker/evaluation.py`, `eval/ground_truth/`, `tests/test_tracking_regression.py`, `tests/test_rules.py` | |

Suggested next steps for Hania:
1. **Review the detector and tracker change** (`yolo26s` + `config/trackers/bytetrack-nigah.yaml`) and the ground-truth files. Re-run the two evaluation commands above and check that you get the same numbers.
2. **Grow the evaluation set.** This matters most. Add clips with more occlusions, other cameras and other zones (for example the dense east walkway in vtest), using the same JSON format. Until then, accuracy beyond these two clips is unproven.
3. **Fix the speed for live cameras without losing accuracy.** Measure `yolo26s` at 480 px on more clips, try an OpenVINO or ONNX export for CPU, or use a GPU. Keep `frame_stride = 1` unless the evaluation shows otherwise.
4. Tune `confirm_frames`, `min_score` and the tracker using the evaluation, not by eye. Change one thing at a time and keep the regression tests passing.
