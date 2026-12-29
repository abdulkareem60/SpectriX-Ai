# Shared staging (free plans)

One shared copy of SpectriX Ai for the whole team to test together: **one website link**, **one shared Supervisor login**, and the same incidents, saved zones and camera preview for everyone while a worker is running. Everything runs on free plans.

| Part | Where | Notes |
|---|---|---|
| Website (Next.js) | Vercel **Hobby** | Its production address is the one link you share |
| API (FastAPI, Docker) | Render **Free** | Sleeps when idle; the first request after a quiet period takes about a minute |
| Accounts and data | Firebase **Spark** (no billing) | Authentication and Firestore |
| Detection worker | One teammate's laptop | Needs the camera and CPU. Only one worker per camera ID |

This is for **test data only**. It is not production: one shared login, no per-person audit trail, and a camera preview served over the internet.

## Free-plan limits that matter

These come from the providers' public pages when this was written. Check the live pages and consoles before relying on a number.

- **Render Free:** a service sleeps after about 15 minutes without traffic and takes about a minute to wake. Free web services get 750 instance hours per workspace per month; one always-on service uses about 744. Two services (production's and staging's API) share those hours, so let both sleep when nobody is testing, or use a second workspace. An open dashboard tab or a running worker keeps it awake.
- **Vercel Hobby:** for personal, non-commercial use under Vercel's terms. Confirm that this project qualifies before using it.
- **Firebase Spark, Firestore:** about 50,000 reads and 20,000 writes per day, 1 GiB stored, one free database per project. When the daily limit is reached, Firestore requests fail until it resets (midnight US Pacific) and the API returns errors. Since 2026-12-27 the API answers these with 503 `storage_limit_reached` (CORS headers included) and the console says the database limit was reached instead of "check your connection". The limit was reached on 2026-12-27 (86K reads in 24 h). To save reads, the console makes no periodic API requests from a hidden tab and catches up when the tab is shown; pushed alerts still arrive.
- **Read use (estimate, not measured):** the website refreshes the incident list every 15 seconds and does not pause when its tab is hidden, and the worker checks for changed zones on a timer. A few dashboard tabs left open all day can use up the daily reads. Close tabs when you are not testing, keep `zone_poll_seconds = 60` or higher, and look at Firebase console, Firestore, Usage after the first full day.

## Order of setup

The API and the website need each other's addresses, so go in this order. Each step is done by the project owner in the provider's own console.

1. **Firebase** (below), then 2. **Render**, then 3. **Vercel**, then 4. put the Vercel address into Render's `CORS_ORIGINS`, then 5. the shared login and starter zone, then 6. the worker.

### 1. Firebase (Spark)

1. Create a project with a real ID such as `spectrix-ai-staging`. A `demo-` ID only works on the local emulators. Turn Google Analytics off and do not attach billing.
2. **Authentication**: Get started, enable **Email/Password** only. Once the shared login exists (section 4), open Settings, User actions and, if "Enable create (sign-up)" is shown, turn it off. Accounts with no role are refused by the API anyway.
3. **Firestore Database**: Create database, Standard edition, Native mode, a region near the team (it cannot be changed later), production-mode rules.
4. Deploy the rules and indexes from this repository (from the repository root). The rules deny all direct browser access; everything goes through the API:
   ```powershell
   npx firebase-tools@15 login
   npx firebase-tools@15 deploy --only firestore --project <staging-project-id>
   ```
5. **Project settings, Your apps, Web app**: register a web app (skip Hosting) and note `apiKey`, `authDomain` and `projectId`. These are public identifiers, not secrets.
6. **Project settings, Service accounts, Generate new private key.** This JSON file is a secret. It goes only into Render's environment settings and, briefly, into the login script below. Never put it in Git, chat or a screenshot, and delete the downloaded copy when you are done.
7. After the website address exists: Authentication, Settings, Authorized domains, add the Vercel domain. In Google Cloud Console, APIs & Services, Credentials, restrict the browser API key to that domain (HTTP referrers).

### 2. Render (Free): the API

1. New, Web Service, from this GitHub repository, branch `main`, **Root Directory `backend`**, Runtime **Docker**, Instance Type **Free**, the nearest region.
2. Leave the health-check path empty (`/health` reads Firestore, which would spend quota on every check). Turn Auto-Deploy off so the test target only changes when someone deploys.
3. Environment variables:

   | Variable | Value |
   |---|---|
   | `APP_ENV` | `production` |
   | `FIREBASE_PROJECT_ID` | the staging project ID |
   | `STORAGE_BACKEND` | `firestore` |
   | `WORKER_API_KEYS` | one generated key per teammate who runs a worker, comma-separated |
   | `CAMERA_LIVE_URLS` | optional, for live video: `cam-staging=http://127.0.0.1:8889/cam-staging/whep` (see [`live-video.md`](live-video.md)) |
   | `LIVE_RUNNER_URL` | for live monitoring: the Modal `web` address (see [`live/README.md`](../live/README.md)) |
   | `LIVE_RUNNER_KEY` | for live monitoring: a generated secret (secret), the same value as in the Modal secret `spectrix-live-api` |
   | `CORS_ORIGINS` | the website address, `https://<project>.vercel.app`, no trailing slash (use `http://localhost:3000` until it exists) |
   | `FIRESTORE_COLLECTION_PREFIX` | `staging_` for a staging API that shares a Firebase project with production; empty otherwise. See "A separate staging API" |
   | `VAPID_PRIVATE_KEY` | optional, for phone and laptop notifications (secret): see section 6 |
   | `GCP_SERVICE_ACCOUNT_JSON` | the whole service-account JSON (secret). The container writes it to a private temp file at start and removes it from the environment |

   Do not set any emulator variables. In `production` the API refuses to start if they are set.
4. Deploy. Note the address `https://<name>.onrender.com`.

To generate a worker key: `.venv\Scripts\python -c "import secrets; print(secrets.token_urlsafe(32))"` from `backend/`. Give each person their own key; a lost key is removed from the list without affecting the others.

### 3. Vercel (Hobby): the website

1. Add New, Project, import this repository, Framework **Next.js**, **Root Directory `frontend`**.
2. Production environment variables, set **before the first deploy** because they are built into the pages:

   | Variable | Value |
   |---|---|
   | `NEXT_PUBLIC_API_BASE_URL` | the Render address |
   | `NEXT_PUBLIC_FIREBASE_API_KEY` | the web `apiKey` |
   | `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | the web `authDomain` |
   | `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | the staging project ID |
   | `NEXT_PUBLIC_PREVIEW_CAMERA_ID` | `cam-staging` |

   Leave `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` unset.
3. Deploy. The **production** address (`https://<project>.vercel.app`) is the one link to share. Make sure Deployment Protection does not put a Vercel login in front of it. Preview deployments get other addresses and are blocked by the API's CORS list, so share only the production address.
4. Put that address into Render's `CORS_ORIGINS` and redeploy the API.

### 4. The shared login and the starter zone

Run both from `backend/` on the owner's laptop, after `py -3.14 -m venv .venv` and `.venv\Scripts\python -m pip install -r requirements-dev.txt`.

**Create the login** (a real project, with the service-account key file; the script refuses emulator settings, `demo-` projects and weak passwords):
```powershell
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\path\to\service-account-key.json"
.venv\Scripts\python scripts\create_staging_user.py --project <staging-project-id> --email <login-email>
Remove-Item Env:GOOGLE_APPLICATION_CREDENTIALS
```
It asks for the password and never prints it. Use a random password of at least 20 characters from a password manager, share it with the team through that manager, and never put it in the repository, README or chat. Do not reuse `local-dev-only-password`: that one is public. The role is `supervisor`, so everyone can save zones on the website's **Zones** page. Delete the key file when you are done.

**Starter zone for the laptop worker (no longer used in the app).** Zones now belong to a browser profile and are drawn on the website's **Zones** page; this script needs a browser key and is refused. Kept for reference:
```powershell
.venv\Scripts\python scripts\put_staging_zone.py --api-url https://<name>.onrender.com --web-api-key <apiKey> --email <login-email> --referer https://<project>.vercel.app/
```
It wakes the API first (up to 150 seconds), asks for the password, and saves `zone-staging-right`, the right half of a 640x480 picture, on camera `cam-staging`. Running it again saves the next version. Use `--width` and `--height` if the worker analyses another frame size.

To turn the login off when nobody is testing: `create_staging_user.py ... --disable`. Run it again without `--disable` to turn it back on (it asks for the password again).

### 5. The worker

On the laptop that has the camera, in `worker/`, after the normal worker setup (see [`worker/README.md`](../worker/README.md)):

1. `worker\.env`: set `NIGAHSENSE_API_URL` to the Render address, `NIGAHSENSE_WORKER_KEY` to your own key from `WORKER_API_KEYS`, and `NIGAHSENSE_REQUEST_TIMEOUT_SECONDS=70` so the first zone request can wait out a cold start.
2. Copy `config\staging.example.toml` to `runtime\staging.toml`.
3. Start it **after** the zone is saved:
   ```powershell
   .venv\Scripts\python -m nigah_worker --config runtime\staging.toml
   ```
   The log must say it loaded zone `zone-staging-right` from the API. Agree who runs the worker; two workers on `cam-staging` would both send incidents and previews.

### 6. Notifications on phones and laptops (optional)

1. From `backend/`: `.venv\Scripts\python scripts\make_push_key.py | Set-Clipboard`, then paste it as `VAPID_PRIVATE_KEY` in Render's environment. Make it once: a new key ends every existing subscription.
2. On each device: sign in, open **Settings**, turn on **Incident notifications**, allow them, then **Send a test**. On an iPhone (iOS 16.4 or later), first use Share, **Add to Home Screen**, and open the site from there.

Each new incident sends one notification to every subscribed device. Signing out stops them on that device, and a device on which nobody opens the dashboard for 30 days is dropped. Disabling a login does **not** stop devices already subscribed with it: delete its documents in `push_subscriptions` as well.

## A separate staging API

Production and staging must not share one API service: the private-monitoring API refuses the older website, and an older API would list the new private incidents. While they share one Firebase project, keep them apart like this:

1. **Render**: New, Blueprint, this repository and the branch to test. [`render.yaml`](../render.yaml) creates a second Free service with its own keys and asks only for `FIREBASE_PROJECT_ID` and `GCP_SERVICE_ACCOUNT_JSON`. Afterwards add `LIVE_RUNNER_URL` (from step 3) and a new `VAPID_PRIVATE_KEY`. Leave the existing service alone.
2. **Firestore indexes**: `npx firebase-tools@15 deploy --only firestore:indexes --project <project-id>`. Answer **No** if it offers to delete indexes. Wait until the console shows them as Enabled.
3. **Modal**: deploy from `live/` as in its README, with `NIGAHSENSE_API_URL` in the secret `spectrix-live-api` set to the new address and the same `LIVE_RUNNER_KEY`. There is one app name, so check first that production does not use it.
4. **Vercel**, staging project only: set `NEXT_PUBLIC_API_BASE_URL` to the new address, then push `staging` (or redeploy).

Order: API, then website, then worker. To undo, go back in the reverse order. Snapshots stay readable in the Firebase console, in `staging_evidence`.

## Registered people

Face matching needs the two ONNX files on the API (`FACE_MODEL_DIR`) and on the GPU worker (`SPECTRIX_FACE_MODEL_DIR` at deploy). Neither is set on staging yet, so enrolling a photo answers "not set up". Enrol only people who agreed in person, and only after the face-data questions in [decisions](decisions.md) O19 are settled; use test people until then. A camera at head height, a metre or two from where people walk in, gives faces large enough to compare; a ceiling camera usually does not.

## Each testing session

1. Wake the API: `curl.exe https://<name>.onrender.com/health` until it answers `{"status":"ok"...}` (a minute or so after a quiet period).
2. Open the website address and sign in with the shared login. The first time in a browser profile, save the recovery code it shows.
3. On **Zones**, draw a zone on `cam-staging` (zones belong to this browser). On the dashboard, share this device's camera as `cam-staging` and select **Start monitoring**.
4. Walk into the zone and stay about 5 seconds. The incident appears on **Incidents** in this browser profile only.

If the website shows an API error right after a quiet period, wait a minute: the API is waking up and the page recovers on its next refresh.

## What to expect from the free plans

- **Cold start:** after about 15 idle minutes the API sleeps. The next visit shows "API unreachable" for up to about a minute, then recovers by itself.
- **API restarts** (a deploy, or Render recycling the service): the camera preview is kept in the API's memory, so it is empty until the worker's next upload, about a second later. Incidents and zones are in Firestore and are not lost. An incident sent during the restart is retried by the worker with the same ID, so it is stored once.
- **Daily Firestore limit:** if the API starts failing with server errors around the same time every day, check Usage in the Firebase console.

## Private monitoring per browser profile

Everyone still signs in with the one shared login, but monitoring data belongs to the browser profile that started it:
its live view, alerts, incidents, snapshots (also by direct link), previews, zones, reports and notifications. Another
browser profile with the same login sees none of it. The first sign-in in a profile shows a recovery code once; it is
needed only if that profile's site data is cleared or lost, in a private window, on another computer, or after
"Sign out and forget this browser" (Settings). Signing out and back in in the same profile keeps everything.
The stored snapshots stay readable in the Firebase console (Firestore `evidence`) for the project owner.

What this changes for the laptop worker: data it sends with a `WORKER_API_KEYS` key has no owner and is shown in no
browser (it stays in Firestore), and `put_staging_zone.py` can no longer save zones (zones now belong to a browser:
draw them on the website's **Zones** page). For testing in the app, use live monitoring from the dashboard.

## Risks accepted for staging

- One shared credential: the saved-by history on zones will show one user for everyone.
- The camera preview shows whatever the webcam sees, over the internet. Test data only, nobody outside the team in front of the camera, and do not post the address publicly.
- Anyone holding the password has Supervisor rights. Disable the login when it is not needed.
- The repository is public: never commit keys, passwords or `.env` files.

## Not part of staging yet

Live video for people on other computers (it plays only on the laptop that runs the camera relay; everyone else gets about one picture per second, see [`live-video.md`](live-video.md)), and automatic API deploys.
