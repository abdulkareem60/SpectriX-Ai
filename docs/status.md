# Project status

**Checked:** 2026-12-26 (PKT) against `origin/staging` at `fa7df97`. Weapon alerts row: 2026-12-30, `origin/staging` at `9756706`, deployed on staging. Public website row: 2026-12-27 at `05ed37d`. Registered People rows: 2026-12-27, `origin/staging` at `df6cd0f`, deployed and tested on staging. Update this file whenever a status below changes (rules in [CLAUDE.md](../CLAUDE.md#keeping-status-accurate)).

This is the single place for *where things stand*. Feature definitions and acceptance criteria stay in [requirements.md](requirements.md); decisions are in [decisions.md](decisions.md).

## Status labels

| Label | Means | Evidence required |
|---|---|---|
| **IMPLEMENTED** | The code is on `staging` | A commit on `origin/staging` |
| **TESTED** | Say which kind: **CI** (automated tests, green on GitHub), **Local** (run by hand, with date), **Real camera** (people in front of a real webcam, phone or RTSP camera, with date and result) | A CI run, a recorded result, or a doc line with a date |
| **PUSHED** | On `origin/staging` (`main` is behind; see below) | `git ls-remote` / compare |
| **DEPLOYED** | Running on a named environment at that commit | A deployment status or console check, with date |

A green build or CI run never counts as **Real camera** tested.

## Architecture as built

```text
Browser camera (phone / laptop) ──▶ LiveKit Cloud ──▶ GPU worker on Modal (YOLO26s + ByteTrack + zone rule)
                                                         └─ alerts, snapshots, preview (session token) ──▶ FastAPI API
Laptop worker (worker/, file / webcam / RTSP) ── X-Worker-Key ─────────────────────────────────────────▶ FastAPI API
FastAPI API (backend/, Docker on Render) ──▶ Firestore + Firebase Auth (records, snapshots, browser keys)
Next.js console (frontend/, Vercel) ── Firebase ID token + X-Browser-Proof ──▶ FastAPI API
```

- One shared Supervisor login; monitoring data belongs to the **browser profile** that started it ([proposal](proposals/member-accounts.md)).
- Data from the laptop worker key has no owner and is shown in no browser.
- Details: [live/README.md](../live/README.md), [staging.md](staging.md), [live-video.md](live-video.md). [architecture.md](architecture.md) predates the frontend and the live path (see "Doc drift").

## Features

Commit = where it landed on `staging`. "No record" = I found no dated result in the repository, PRs or commit messages; it may have been done but was not recorded.

| Feature | IMPLEMENTED | TESTED: CI | TESTED: Local / Real camera | PUSHED | DEPLOYED |
|---|---|---|---|---|---|
| Person detection + tracking (worker, Modal GPU) | Yes (`25cb729`, tuned `aeae9f0`) | Yes: worker tests, tracking regression | Accuracy on **2 recorded clips** only (2026-11-14). Laptop webcam + Modal T4 latency measured 2026-12-12. RTSP: **never** on a real camera. Live missed/duplicate alerts: **not measured** | Yes | Modal: **unverified** |
| Restricted-zone entry → incident (dedupe, per-person incidents; limits in [decisions C11](decisions.md#c11-in-detail-what-the-rule-does-and-where-it-can-be-wrong)) | Yes (`19fdedc`, `bcfc25b`) | Yes: backend + emulator + worker rules (scripted tracks) | End-to-end with emulators, recorded video: 2026-11-11. Real camera: one staging walk on 2026-12-20, cited in a test docstring: one person got 4 track IDs and **4 alerts**. No later real-camera record | Yes | API: **unverified** |
| Zone editor (UI + API, version history) | Yes (`5ac6f02`, `f450013`) | API only; **no frontend CI** | No record | Yes | Frontend: yes. API: unverified |
| Live monitoring (LiveKit + Modal, one GPU session) | Yes (`9a13d08`, `4de9144`) | No CI job covers `live/` | `live/test_session.py` passed locally 2026-12-26 (session logic only). Real phone/laptop camera through LiveKit: **no record** | Yes | Frontend: yes. Modal runner: **unverified** |
| Private monitoring per browser profile | Yes (`71fd2b5`, `ec64630`) | Yes: `test_browser_privacy.py` | Two-browser staging test (proposal §5, phase 6): **no record** | Yes | Frontend: yes. API: **unverified**. [Proposal](proposals/member-accounts.md) still says "not yet deployed" |
| People count on dashboard | Yes (`78823d7`) | No frontend CI | Count error vs manual counts: **not measured** | Yes | Frontend: yes |
| Phone/laptop notifications (Web Push) | Yes (`5a1385c`) | Yes: `test_push_api.py` | Real device: **no record** | Yes | Needs `VAPID_PRIVATE_KEY` on the API: **unverified** |
| PDF / XLSX reports (in browser) | Yes (`ec91300`) | No frontend CI | Requirements ticks "same incidents as API" and "opens in Excel", undated | Yes | Frontend: yes |
| *Superseded (on `staging` since `b233ea8`):* Registered People **pilot** (printed QR card, no face data; not an approved long-term requirement) | Yes (`15c2b75`, `265f098`) | Yes: `test_people.py`, `test_checkin.py` | Real camera: **not done**; requirements says it needs one | Yes | Frontend: yes. API: unverified |
| Registered People by **face matching** (replaces the QR pilot; use case owner-approved P1, method not approved O7). **Measured: 1 of 6 enrolled entries identified (simulated media); on staging 0 of about 120 entries named** | Yes: `staging` at `df6cd0f` (2026-12-27; `b233ea8`, `9f8d355`, `e9e0c44`, `df6cd0f`) | Not in CI. **Local, 2026-12-27:** backend 293 passed / 17 skipped (+ rejection test after), worker 149 passed, frontend lint/`tsc`/build OK; local browser: desktop and 375 px mobile, dark and light, keyboard-only registration and review, API down, long names, legacy record without name. **Staging, 2026-12-27 14:55–15:12 PKT** (real Render API, Vercel console, Modal v8 GPU worker; fake phone camera = Chrome playing a Pexels test clip; test identities only): register, enrol (real 0.9 gate; enlarged clip stills), permit, revoke, delete; 75 zone incidents (about 120 entries) all alerted; face notes 58 unknown, 15 no face evidence, 2 unclear, 0 likely match; operator rejection hid the candidate (bug found and fixed in `df6cd0f`); a second browser saw no people or incidents, and its signed requests for the first browser's incident got an empty list and 404 | **Simulated media only.** Local: 9 entries, 0 false names in 14 decisions, **1 of 6 enrolled entries identified**. Staging: enrolled test person never named; a photo from the camera clip itself gave only 'unclear' (0.37). Real camera: **not done** | Yes, `feature/people-identity` and `staging` | Staging only: Vercel `e9e0c44` (website and console), Render `df6cd0f` (models fetched and SHA-256 checked at build), Modal `spectrix-live` v8 (2026-12-27 14:48, from `e9e0c44`; rollback v7). `PEOPLE_TEST_IDENTITIES_ONLY` on (default). Production unchanged. **Simpler UI (2026-12-27, `a3bb732`, pushed to `staging`; Vercel staging Ready at `a3bb732`, new code confirmed in the served page; not yet checked with data on staging because Firestore was over its free daily read limit, 86K reads in 24 h, API `/health` answered `storage_unavailable` at 16:30 PKT):** one next step per person, details folded away, plain wording; checked locally at 1366 px and 390 px, dark and light, keyboard. **Quota handling (2026-12-27, `727c0bc`, on `staging`; Render staging API deployed by hand from `727c0bc` at 17:36 PKT, rollback `df6cd0f`; Vercel staging serves it; on staging at 17:37 PKT the API answered 503 `storage_limit_reached` with CORS and the console showed "Database limit reached" and the new message):** hidden tabs make no periodic API requests (local count: 43 in 40 s visible, 0 in 40 s hidden); a used-up Firestore quota shows as "Database limit reached" with a plain message (local, quota error simulated); backend tests pass |
| Possible **weapon** alerts (gun, knife; Hania `c86a82c`, wiring `feature/weapon-detection`). Model P2, licence open (O8). **On for staging tests since 2026-12-30 (owner's request); not reliable** | Yes: `staging` at `9756706` (2026-12-30; `c86a82c`, `d42c84d`, duplicate alerts fixed in `8d93791`, `3dd3151`, `d3b82d3`) | **CI on `9756706`: Backend and Worker passed** (`live/` and the frontend are not in CI). **Local, 2026-12-30:** backend 310 passed / 17 skipped (at `d42c84d`, unchanged since), worker 251 passed (at `9756706`), `live/test_session.py` and `live/test_cloud_weapons.py` passed, frontend lint/`tsc`/build OK. Full path, local (memory API, console, test browser): clip → YOLO + weapon model → v2 event → API (session token) → incident + snapshot → console list, live "new incidents" in 1.4 s, review answer saved by keyboard; desktop and 390 px, dark and light | **No real camera.** 386 Open Images test photos: at 0.6 guns 68%, knives 20%, lookalikes alerted 9%. Synthetic clips at 0.6 with 2 checks: guns 14/20, knives 6/20, lookalikes 1/20. Weapon-free AI clips: about 1 false alert per 30 s ([worker README](../worker/README.md#possible-weapons-onnxweapondetector-staging-flag-off)) | Yes, `staging` (`9756706`, 2026-12-30) | Staging only, **flag on**: Render API deployed by hand from `d42c84d` (2026-12-30 13:17 PKT; rollback: the `727c0bc` deploy) — checked: `/health` ok, review route and v2 schema in `/openapi.json`, unsigned weapon event refused 401. Vercel staging Ready at `9756706`, console serves the weapon code (checked in the served bundle; existing zone incidents and their review unchanged). **Modal `spectrix-live` v13** (2026-12-30 15:43 PKT, weapon detection **on**, from `d3b82d3`; same code as `9756706`: on 2026-12-30 16:22 PKT all 22 code files in the running GPU container had the hashes of that commit, and the weapon model the pinned SHA-256; rollback v10 = flag on without the duplicate fix, v9 = no weapon model; the v8 noted here before was wrong). `VAPID_PRIVATE_KEY` set on Render by the owner, pushes received (the commit of that Render deploy is unverified; `backend/` has not changed since `d42c84d`). The GPU sometimes takes long to start: twice on 2026-12-30 it had not started after more than 3 minutes. **Staging end to end, fake camera playing public-domain M9 footage, a hand drill and a lobby:** event, incident, snapshot, console alert, push (1.0 to 2.9 s after the frame) and review all worked; one pistol scene gave 4 to 6 gun incidents before the fix (v10) and 2 after it (v13, 5 passes, no duplicate). Still wrong: a clear pistol in the second scene missed in every pass, a false knife on a title graphic nearly every pass, now and then a false gun on a head; none on the lobby or drill. Test incidents carry a TEST note. **Accuracy study 2026-12-30, local only, not pushed or deployed** ([results](../worker/eval/weapons/README.md)): on unseen photos the model in use finds 69% of guns and 30% of knives and alerts on 16% of harmless pictures (phones and wallets as guns); 0 false alerts in 4.1 min of weapon-free video. A second, enlarged check exists as an option, default off: not proven better. Recommendation: train a new model; owner decision needed. **Model comparison for handguns in the hand, started 2026-12-30, NOT finished** ([state and how to continue](../worker/eval/handgun/README.md)): Connect T1 is now only the baseline; pass marks and thresholds are locked, the final test run is still going, no new model is chosen or deployed. Rollback condition: once weapon incidents exist, an API older than `d42c84d` cannot read them. Production unchanged |
| Alert snapshots as evidence (live path; still JPEGs, not video) | Yes (stored via API as Firestore `evidence` documents) | Yes (backend) | No record | Yes | API: unverified |
| Analytics page | Yes (`349308a`) | No frontend CI | No record | Yes | Frontend: yes |
| Closed-loop response (team, escalation, SOS, picture check, proof drill) | **No**: only on `feature/closed-loop-response` (`433e5bf`, 2026-12-24) | **No CI run** (no PR opened, so workflows did not trigger) | No record | Branch only | Vercel **preview** builds succeeded; not on staging |
| Public website: Home, Platform, AI capabilities, Solutions, Pricing, Book a demo, Credits (`frontend/app/(marketing)`) | Yes, `132efb2` + `da69ccb` + `b58dc86` + `05ed37d` (2026-12-27). Statuses on every capability; nothing called Available; quotation pricing; detection pictures are real YOLO26s + ByteTrack output on licensed Pexels clips (zones drawn for the demo); industry sections use Google Flow (Veo 3.1 Lite) loops and tiles, each marked AI-generated in an info note and the footer (no visible captions since `05ed37d`) (60 credits, owner's DBMS Project account). Book a demo needs `NEXT_PUBLIC_SALES_EMAIL` (unset) | No frontend CI (pushed to `staging` directly) | **Local, 2026-12-27:** lint, `tsc`, build OK (console routes all still build). Screenshots: Chrome 1366×607 every page; in-app 375×812 Home (no horizontal overflow, menu, phone video crop). One H1 per page, canonical, Open Graph, JSON-LD, robots `noindex`. **Not done:** Lighthouse / Core Web Vitals measurement, Safari/Firefox, screen-reader pass, Real camera: not applicable | Yes, `staging` `05ed37d` (2026-12-27) | Staging website `spectrixai-staging.vercel.app`: yes (Vercel success on `da69ccb`; all pages, `robots.txt`, `sitemap.xml`, hero video 200; console `/login` renders; checked 2026-12-27). Canonical/sitemap use `spectrix-staging.vercel.app` until `NEXT_PUBLIC_SITE_URL` is set. Production `spectrixai.vercel.app`: unchanged (still the old landing page) |
| Loitering, line crossing, camera health, unattended objects, fall detection, face recognition | No | — | — | — | — |

Feature numbers and acceptance criteria: [requirements.md](requirements.md). Face recognition is **not approved or built** ([decisions O7](decisions.md#open-undecided)). No decision is recorded as owner-approved yet ([decisions](decisions.md#approved)).

## Branches and PRs (2026-12-26)

| Branch / PR | State |
|---|---|
| `staging` `fa7df97` | Integration branch. 28 commits ahead of `main`, 0 behind. The six 2026-12-24 commits were pushed directly, not through PRs |
| `main` `8acbb74` | Protected by ruleset "Protect main" (PR + 1 approval). Last change 2026-11-28 |
| [PR #7](https://github.com/abdulkareem60/SpectriX-Ai/pull/7) `staging` → `main` | Open, mergeable, **review required, no reviews yet**. All checks green on `fa7df97`. Its description was written for `349308a` (2026-12-18) and is out of date (it says reports and registered people are not built) |
| `feature/closed-loop-response` | 1 commit ahead of `staging`, no PR |
| `feature/registered-people-pilot` | Same commit as `staging` |
| `feature/api-incidents`, `feature/person-zone-worker`, `feature/monitoring-ui`, `feature/incident-review-ui`, `feature/browser-private-sessions`, `feature/console-insights-pages` | 0 ahead of `staging`: everything on them is already in `staging` |

## Environments

| Environment | What is verified | Not verified |
|---|---|---|
| Vercel `spectrix-ai-staging` and `spectrix-ai-staging-branch` (staging frontend) | GitHub status "Deployment has completed" for `fa7df97`. `spectrix-staging.vercel.app`, `spectrixai-staging.vercel.app`, `spectrix-ai-staging-branch.vercel.app` answered HTTP 200 on 2026-12-26 | Which of these addresses is the one shared with the team; which commit each serves now |
| Vercel production frontend `spectrixai.vercel.app` | Answered HTTP 200 on 2026-12-26 | PR #7 (2026-12-18) says it serves promoted build `8e05134`; not checked since |
| Render staging API | `render.yaml` defines `spectrix-ai-staging-api`, auto-deploy **off** | Its address (not in the repo), whether it exists, and which commit it runs. PR #7 says "the Render API already builds from staging" |
| Modal `spectrix-live` (GPU runner) | Code in `live/app.py` | Deployed version; no deploy record in the repo |
| Firebase (Auth, Firestore) | Rules and indexes in the repo | Deployed rules/indexes; project ID (not in the repo) |

No GitHub Deployments are recorded; Vercel reports only through commit statuses. Render, Modal and Firebase need the owner's consoles.

## Known blockers and risks

1. **Deployed backend state is unknown.** Render, Modal and Firebase cannot be checked from this checkout, so no API feature can be called DEPLOYED.
2. **No real-camera validation is recorded** for live alerts, private monitoring, notifications or the registered-people pilot.
3. **PR #7 needs a reviewer** other than the author; its description is stale.
4. **CI is not a required check** on `main`, there is **no frontend CI** (lint, `tsc`, build) and no CI for `live/`.
5. **Free-plan limits** (Render sleep and 750 h/month, Firestore 50k reads/day): see [staging.md](staging.md#free-plan-limits-that-matter).
6. **Doc drift:** [requirements.md](requirements.md) and [architecture.md](architecture.md) still say the frontend has no code; the [proposal](proposals/member-accounts.md) says not deployed. This file overrides them on status until they are updated.

## Next three priorities (proposed, not approved)

These are my suggestions from the evidence above. They become priorities only when you approve them; then record that in [decisions.md](decisions.md).

1. **Record what is deployed:** Render service, its commit and env vars present (names only), Modal app version, Firebase indexes. Update the Environments table.
2. **One recorded real-camera session on staging:** the two-browser privacy test (proposal §5) plus walk-in alerts, with results and date in this file.
3. **Decide `feature/closed-loop-response`:** open a PR into `staging` so CI runs, or park it; then refresh PR #7's description and get it reviewed.
