# SpectriX Ai

**Intelligent Surveillance & Safety** — an AI-assisted surveillance and safety monitoring web application.

> **Name change.** The project was called NigahSense. Its display name is now **SpectriX Ai**. Some technical identifiers still use the old name until a planned migration: the repository URL, the `nigah_worker` package, `NIGAHSENSE_*` environment variables, the `demo-nigahsense` Firebase project ID and the `x-nigahsense-polygon-rules` schema key. Keep using them exactly as written for now.

| Document | Purpose |
|---|---|
| [Project brief](docs/project-brief.md) | Scope, technology choices, team roles |
| [Requirements](docs/requirements.md) | The 12 features: behaviour, acceptance criteria, current status |
| [Architecture](docs/architecture.md) | Components, data flow, contracts, auth, failure handling |
| [Accuracy evaluation](docs/accuracy-evaluation.md) | How detection and alert accuracy is labelled, measured and recorded |
| [Shared staging](docs/staging.md) | One website link and one shared test login for the team, on free plans (Render, Vercel, Firebase Spark) |
| [Contributing](CONTRIBUTING.md) | Team branches, PR and review workflow, definition of done |

| Path | Contents |
|---|---|
| [`contracts/`](contracts/) | Shared event and incident contracts (worker ↔ API ↔ frontend) |
| [`backend/`](backend/) | FastAPI incident API (Python 3.14) |
| [`worker/`](worker/) | Vision worker: video → person tracking → restricted-zone events → API. Setup and the full local flow are in [`worker/README.md`](worker/README.md) |
| `firebase.json`, `firestore.rules`, `firestore.indexes.json` | Firebase Emulator Suite and Firestore configuration |

## Backend: first milestone API

The API receives restricted-zone events from the vision worker, stores one incident per occurrence in Firestore (metadata and evidence **references** only, never video bytes), and lets signed-in operators list, inspect and acknowledge incidents.

### Prerequisites

| Tool | Version | Why |
|---|---|---|
| Python | 3.14.x | Backend runtime |
| Node.js | 24 LTS | Runs the Firebase CLI |
| Java | 21 or newer | Required by the Firestore emulator |
| Firebase CLI | 15.x (`npx firebase-tools@15`) | Local emulators |

No Firebase account or credentials are needed for local work: the project ID `demo-nigahsense` runs fully on the emulators.

### Setup

Windows (PowerShell), from the repository root:

```powershell
cd backend
py -3.14 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
Copy-Item .env.example .env
```

macOS/Linux:

```bash
cd backend
python3.14 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
cp .env.example .env
```

Then edit `backend/.env` and set `WORKER_API_KEYS` to a generated secret:

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

### Run locally

Terminal 1, from the repository root: start the Firestore and Auth emulators (emulator UI at http://127.0.0.1:4000).

```bash
npx firebase-tools@15 emulators:start --only firestore,auth --project demo-nigahsense
```

Terminal 2, from `backend/`: start the API (interactive docs at http://127.0.0.1:8000/docs).

```bash
.venv/Scripts/python -m uvicorn app.main:app --reload --port 8000
```

On macOS/Linux use `.venv/bin/python` instead of `.venv/Scripts/python`.

### Test

From `backend/`, unit and API tests (no emulator needed; they use in-memory storage and a fake token verifier):

```bash
.venv/Scripts/python -m pytest
```

From the repository root, the same core flows against the real Firestore emulator. On Windows `cmd` runs the script, so keep the backslashes:

```bash
npx firebase-tools@15 emulators:exec --only firestore --project demo-nigahsense "cd backend && .venv\Scripts\python -m pytest -m emulator"
```

### Environment variables

Set in `backend/.env` (see [`backend/.env.example`](backend/.env.example)). Never commit `.env` or service-account keys.

| Variable | Required | Purpose |
|---|---|---|
| `APP_ENV` | No (`development`) | `development`, `test` or `production`. `/docs` is disabled in production |
| `FIREBASE_PROJECT_ID` | Yes | `demo-nigahsense` locally; the real project ID in production |
| `STORAGE_BACKEND` | No (`firestore`) | `firestore`, or `memory` for throwaway experiments |
| `WORKER_API_KEYS` | Yes, for ingestion | Comma-separated worker secrets. If empty, `POST /v1/events` returns 503 |
| `LIVE_RUNNER_URL` | For live monitoring | The Modal `web` address (`live/app.py`). Empty: `/v1/live/*` answers 503 |
| `LIVE_RUNNER_KEY` | For live monitoring | Secret shared with the Modal runner (`spectrix-live-api` secret). Only the API may control the GPU |
| `BROWSER_REGISTRATIONS_PER_DAY` | No (`50`) | New browser profiles the API accepts per day |
| `OPERATOR_ROLES` | No | Custom-claim roles allowed on operator endpoints (default `operator,supervisor,admin`) |
| `ZONE_EDITOR_ROLES` | No | Roles allowed to create or change zones (default `supervisor,admin`); each must also be in `OPERATOR_ROLES` |
| `FACE_MODEL_DIR` | No | Folder with `face_detection_yunet_2023mar.onnx` and `face_recognition_sface_2021dec.onnx` (OpenCV Zoo; never in the repo). The Docker image downloads both at build time, checks their SHA-256 and sets this to `/opt/face-models`. Unset: Registered People works without face matching, and enrolling a photo answers `503` |
| `PEOPLE_TEST_IDENTITIES_ONLY` | No | Default `true`: only people marked as authorised test identities can be registered. Keep it on until real enrolment is approved (decisions O19) |
| `CORS_ORIGINS` | No | Allowed frontend origins (default `http://localhost:3000`) |
| `VAPID_PRIVATE_KEY` | No | Turns on phone and laptop notifications. Make one with `scripts/make_push_key.py`. A secret; empty means off |
| `VAPID_SUBJECT` | No | Contact address push services see, `https://` or `mailto:` (default: the website) |
| `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST` | Local only | Emulator addresses. The app refuses to start with these in production |
| `GOOGLE_APPLICATION_CREDENTIALS` | Production only | Path to a service-account key kept outside the repo, or omit to use the host identity |

### Endpoints

All errors use `{"error": {"code", "message", "details?"}}`. Timestamps are UTC; display them in Asia/Karachi (PKT).

| Method and path | Caller | Purpose |
|---|---|---|
| `GET /health` | Anyone | Liveness plus a storage check (`503` if Firestore is unreachable) |
| `POST /v1/events` | Vision worker (`X-Worker-Key`) | Ingest one vision event v1. `201 created`, or `200` with `duplicate` / `merged` |
| `POST /v1/browsers` | Operator, proof signed by the new key (`jwk` header) | Body `{"public_key", "label"?}`. Sets up this browser profile. The first answer has its `recovery_code`, shown once |
| `GET /v1/browsers/me` | Browser | This browser's ID |
| `POST /v1/browsers/forget` | Browser | Stops this browser's key. Its data stays stored; only the recovery code shows it again. `204` |
| `POST /v1/browsers/recover` | Operator, proof signed by the new key | Body `{"public_key", "recovery_code"}`. Moves that data to this new key, stops the old keys, returns a new code |
| `POST /v1/live/state`, `/v1/live/start`, `/v1/live/stop` | Browser | This browser's monitoring session on the GPU. Another browser's session shows only as `busy` |
| `POST /v1/live/join` | Browser | Body `{"camera"?, "device"}`. A LiveKit pass for this browser's own room |
| `POST /v1/worker/session/end` | GPU worker (session ingest token) | The session ended; its token stops working a minute later. `204` |
| `GET /v1/incidents` | Browser | List newest first. Filters: `status`, `camera_id`, `event_type`, `occurred_from`, `occurred_to`; paging with `limit` (1–100) and `cursor` → `next_cursor` |
| `GET /v1/incidents/{id}` | Browser | One incident |
| `POST /v1/incidents/{id}/acknowledge` | Browser | Body `{"note"?: string ≤ 500}`. Repeating it keeps the first acknowledgement |
| `PUT /v1/cameras/{camera_id}/zones/{zone_id}` | Zone editor (supervisor, admin) and Browser | Body: a zone v1. Version 1 creates (`201`), the next version updates (`200`), any other version gives `409 version_conflict`. Every version is kept |
| `GET /v1/cameras/{camera_id}/zones` | Browser | `{"camera_id", "zones": [...]}`: every current zone on the camera, enabled or not (zone editor); empty list if none |
| `GET /v1/cameras/{camera_id}/zones/{zone_id}` | Browser | The current zone, or `404 zone_not_found` |
| `GET /v1/worker/cameras/{camera_id}/zones` | Vision worker (`X-Worker-Key`) | Every current zone on the camera (the worker uses the enabled ones); empty list if none |
| `PUT /v1/worker/cameras/{camera_id}/preview` | Vision worker (`X-Worker-Key`) | Raw `image/jpeg` body (≤ 512 KB) with optional `X-Captured-At`. Replaces the camera's latest preview frame, kept in memory only. `204` |
| `GET /v1/worker/cameras/{camera_id}/identity` | GPU worker (session ingest token) | `{"enabled": bool, "model": ...}`: look for faces only while this session's owner has someone enrolled |
| `POST /v1/worker/cameras/{camera_id}/identity` | GPU worker (session ingest token) | Face templates (≤ 5) and one face crop of the person behind one entry, or why there are none. `204`. The API decides who it was ([requirements §9](docs/requirements.md#9-registered-person-recognition)) |
| `/v1/people…`, `/v1/identity`, `/v1/incidents/{id}/identity…` | Operator (people, faces, permissions, audit: supervisor/admin) | Registered People per browser profile: register, consent, delete, enrol or remove faces, permissions, site time zone, audit; identity notes and review per incident |
| `GET /v1/cameras/{camera_id}/preview` | Browser | The latest preview JPEG, with `X-Preview-Age-Seconds` (by the API's clock) and `X-Captured-At`. `404 preview_not_available` before the first frame |
| `GET /v1/push/config` | Operator | `{"public_key"}` for subscribing to notifications; `null` when they are not set up |
| `PUT /v1/push/subscription` | Browser | Send new incidents to this browser (a `PushSubscription`). Repeat it to renew; it ends after 30 days without renewal. `204` |
| `POST /v1/push/subscription/remove` | Operator | Body `{"endpoint"}`. Stops them. `204` |
| `POST /v1/push/test` | Browser | Body `{"endpoint"}`. A test notification to the caller's own device; no incident is created. `204` |

**Operator** means a Firebase ID token (`Authorization: Bearer <token>`) whose custom claim `role` is in `OPERATOR_ROLES`. Without a token the API returns 401; with the wrong role, 403.

**Browser** means an operator whose request also carries `X-Browser-Proof`: a short ES256 signature, by this browser profile's registered key, of the method, path, time and a one-time ID (see [`docs/proposals/member-accounts.md`](docs/proposals/member-accounts.md)). Monitoring data (incidents, snapshots, previews, zones, live events, notifications) belongs to the browser profile whose monitoring session made it: another browser, even with the same login, gets `404` for it, exactly as for something that does not exist. Data with no owner (sent with a laptop worker key) is shown to no browser; it stays in Firestore for inspection. Evidence: `GET /v1/evidence/{camera_id}/{event_id}.jpg` (Browser).

### Using the contract

- **Vision worker (Hania):** send JSON matching [`contracts/vision-event.v1.schema.json`](contracts/vision-event.v1.schema.json) to `POST /v1/events` with the `X-Worker-Key` header. Reuse `event_id` on retries, and keep `idempotency_key` stable per occurrence. Upload media first and send only its reference. To try the API without the worker:
  ```bash
  .venv/Scripts/python scripts/send_sample_event.py --key <your WORKER_API_KEYS value> --repeat 2
  ```
- **Frontend (Minal, Musaykah):** build types from [`contracts/examples/incident.v1.json`](contracts/examples/incident.v1.json) and keep mock data in exactly that shape. With the emulators running, get a local operator token from `backend/` and send it as `Authorization: Bearer <token>`:
  ```bash
  .venv/Scripts/python scripts/dev_operator_token.py --role operator
  ```
  In the real app the token comes from the Firebase JS SDK (`getIdToken()`); roles are set server-side as custom claims.
- Contract changes go through a reviewed PR approved by Abdul Kareem (see [`contracts/README.md`](contracts/README.md)).

### Not in this increment

Incident resolution and review outcomes, cameras and zones configuration, evidence upload and signed viewing URLs, and the other milestone features. Composite indexes for production queries are declared in `firestore.indexes.json`; the emulator does not enforce them.
