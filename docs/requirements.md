# SpectriX Ai requirements

What each of the 12 agreed features must do, how we will know it works, and where it stands **in the code today**. Scope and team roles come from the [project brief](project-brief.md); system design is in [architecture.md](architecture.md); how accuracy is measured is in [accuracy-evaluation.md](accuracy-evaluation.md).

This is a living document. Change it through a reviewed PR when a decision or a status changes, so the history stays in Git.

## Status labels

| Label | Meaning |
|---|---|
| **Implemented** | In the code on `feature/api-incidents` (PR #3, or already merged to `main`), with automated tests |
| **Partial** | Some parts exist; the missing parts are listed |
| **Planned** | Agreed feature, no code yet |
| **Needs validation** | Feasibility, accuracy, privacy or hardware still has to be proven before we commit to a design |

Accuracy targets are **to be agreed after the baseline** measurements in [accuracy-evaluation.md](accuracy-evaluation.md). None are set yet. Acceptance criteria that depend on accuracy refer to those agreed targets.

## Summary

| # | Feature | Status | Lead |
|---|---|---|---|
| 1 | Person detection and tracking | Implemented (baseline); needs validation | Hania |
| 2 | Restricted areas | Implemented in worker and API; UI planned | Abdul Kareem, Hania |
| 3 | Loitering | Planned | Hania |
| 4 | Directional line crossing | Planned | Hania |
| 5 | Counting and occupancy | Partial: zone counts on the dashboard | Hania |
| 6 | Alerts with video evidence | Partial | Abdul Kareem, Musaykah |
| 7 | Incident search | Partial | Abdul Kareem, Musaykah |
| 8 | Camera health | Planned | Abdul Kareem, Musaykah |
| 9 | Registered people (face matching on the zone camera; replaces the QR pilot) | Built on a local branch; needs a real-camera test | Hania, Abdul Kareem |
| 10 | Unattended objects | Planned; needs validation | Hania |
| 11 | PDF and XLSX reports | Built | Musaykah, Abdul Kareem |
| 12 | Possible fall detection | Planned; needs validation | Hania |

The Next.js frontend (Minal: monitoring, cameras, zone editing; Musaykah: incidents, evidence, reports) has **no code in the repository yet**. Every user-facing criterion below is therefore planned, even where the backend part exists.

## Cross-cutting requirements

These apply to every feature.

- **Possible versus confirmed.** A detection is a *possible* event until an operator reviews it. Incidents carry `review_outcome` (`unreviewed`, `confirmed`, `false_alert`, `uncertain`), separate from `status` (`new`, `acknowledged`). Today only acknowledgement has an endpoint; setting the review outcome is planned. The UI must show detector scores as detector confidence, never as system accuracy.
- **No video in Firestore.** Incident records hold metadata and evidence *references* only.
- **Access control.** Operator data needs a Firebase ID token with an allowed `role` claim, and events need the worker key (see [architecture.md](architecture.md#authentication-boundaries)). Footage and registered-person data must stay limited to authorised roles.
- **Time.** APIs use UTC; the UI shows Asia/Karachi (PKT).
- **Shared contracts.** Worker, API and frontend agree on payloads in [`contracts/`](../contracts/README.md). A change needs a reviewed PR.

---

## 1. Person detection and tracking

**Description.** Find people in each video frame and give each person a track ID that stays the same while they remain in view.

**Key behaviour**
- Input from a recorded file, a local webcam or an RTSP camera, with reconnect on failure.
- The person detector and tracker are configurable. The current default is YOLO26s with ByteTrack (`fuse_score` off); the reason is in [`worker/config/trackers/bytetrack-nigah.yaml`](../worker/config/trackers/bytetrack-nigah.yaml).
- Every frame is processed (`frame_stride = 1`). Skipping frames caused ID switches in evaluation.

**Status: Implemented (baseline); needs validation.**
- Measured only on 2 clips from one camera (see [accuracy-evaluation.md](accuracy-evaluation.md#current-results)).
- RTSP reconnect was tested only against an address with no camera, never a real camera.
- The webcam input was tested only with a short dry run.
- About 3 fps on the development laptop's CPU, slower than a live 7–10 fps camera.
- Showing live video in the browser is not built.

**Acceptance criteria**
- [x] A recorded file, a webcam index or an RTSP URL from the environment can be selected in config; a bad path or URL gives a clear error, not a crash. *(tests: `worker/tests/test_sources_pipeline.py`)*
- [x] A lost webcam or RTSP connection is retried with backoff, and passwords in RTSP URLs never appear in logs.
- [ ] On every clip in the evaluation set, person-detection and ID-switch results are recorded, and they meet the targets agreed after the baseline.
- [ ] The worker keeps up with the agreed camera frame rate on the agreed deployment hardware, with every frame processed.
- [ ] RTSP has been run against a real camera for an agreed duration, including a disconnect and reconnect.

## 2. Restricted areas

**Description.** Raise one alert when a person enters a polygon zone that is restricted on that camera.

**Key behaviour**
- Zones are normalised polygons per camera, written in the worker's TOML config.
- A person is inside when the bottom centre of their box (their feet) is inside the polygon.
- The rule does the following:
  - confirms entry over `confirm_frames` frames;
  - ignores brief exits (`exit_frames`);
  - remembers a track through short gaps;
  - gives every person their own incident and alert, even when two enter together or seconds apart;
  - counts the same person coming back within the re-entry cooldown (30 s) in their open incident, with no second alert.
- Each confirmed entry sends one `restricted_zone_entry` event. The API turns it into one incident, and retries and repeat frames never create a second incident.

**Status: Implemented** in the worker and API (on PR #3; the API is on `main`).
- Zones can only be edited in the TOML file. Zone editing through the API or UI (Minal) is **planned**.
- Schedules (for example "restricted after 18:00") are **planned**.

**Acceptance criteria**
- [x] Point-in-polygon is correct for convex and concave zones, including edges. *(`test_zones.py`)*
- [x] A person standing in a zone produces one event, not one per frame; short flicker or gaps do not re-alert. *(`test_rules.py`)*
- [x] A repeated `event_id` returns `duplicate`, and the same `idempotency_key` returns `merged`; neither creates a new incident. *(`backend/tests/test_events.py`, emulator tests)*
- [x] Recorded video → event → Firestore incident → list, get and acknowledge works end to end with the emulators (manual run, 2026-11-11).
- [ ] On the evaluation set: every true entry is alerted once, with no duplicates or false alerts beyond the agreed targets.
- [ ] An operator can draw, edit and save a zone in the UI, and the worker uses it without a code change.

## 3. Loitering

**Description.** Alert when a person stays inside a zone longer than a configured dwell time.

**Key behaviour.** Dwell time is measured per track from confirmed entry. It must survive short occlusions without restarting, and it alerts once per stay. It is a new event type, so it needs a contract update.

**Status: Planned.**

**Acceptance criteria**
- [ ] The contract gains a loitering event type (reviewed contract PR), and the API stores it as an incident.
- [ ] A person inside longer than the dwell time gives exactly one alert; a person leaving earlier gives none.
- [ ] An occlusion shorter than the configured gap does not reset the dwell timer.
- [ ] Alert-time error and missed or false alerts are measured on labelled clips (see [accuracy-evaluation.md](accuracy-evaluation.md#later-features)).

## 4. Directional line crossing

**Description.** Alert when a person crosses a configured line in a chosen direction (for example "into the stockroom").

**Key behaviour.** A line has a direction. Crossing is decided from the track's foot position before and after the line, and wobbling on the line must not count twice. It is a new event type, so it needs a contract update.

**Status: Planned.**

**Acceptance criteria**
- [ ] A crossing in the configured direction gives one event; the opposite direction gives none (unless configured).
- [ ] Standing on the line or stepping back and forth across it does not create repeated events.
- [ ] Direction errors and missed or extra crossings are measured on labelled clips.

## 5. Counting and occupancy

**Description.** Count people entering or leaving an area, and show current occupancy against a configured capacity.

**Key behaviour.** Counts come from line crossings or zone presence. Occupancy can alert above capacity. Counts must not drift when tracks are lost and found again.

**Status: Partial.** The dashboard's "People count" panel shows:
- **Inside restricted zones now:** worked out in the browser from the boxes the GPU worker sends for every analysed picture (the middle value of the last second, so one missed picture does not change it). It is blank, not 0, when no camera is monitored or the camera has no zone. After monitoring stops it clears within about 6 seconds.
- **Entries today** (since midnight PKT, in total and per zone): the sum of `event_count` over today's incidents. It counts entries, not different people: someone who enters twice counts twice. At most the newest 1,000 incidents of the day are read; above that the number ends in "+".

Nothing new is stored and there is no API endpoint for counts. Capacity alerts and counting by line crossing are not built, and count error has not been measured against manual counts.

**Acceptance criteria**
- [ ] Occupancy and counts are available per camera and area, through the API and UI. *(UI only, for restricted zones)*
- [ ] An alert fires once when occupancy goes above capacity, and again only after it has dropped back below.
- [ ] Count error against manual counts is measured on labelled clips.

## 6. Alerts with video evidence

**Description.** Each alert reaches operators with a snapshot or short clip they can review.

**Key behaviour.**
- The worker uploads media to storage, then sends only a reference in the event; it never sends bytes or invents a URL.
- The API stores references, and the frontend gets viewable links from the API.
- Operators can acknowledge the alert.

**Status: Partial.**

| Part | Status |
|---|---|
| Event → incident, list, detail, acknowledge (`POST /v1/incidents/{id}/acknowledge`) | Implemented |
| `evidence` reference field in the contract, validated and stored by the API | Implemented |
| Worker capturing and uploading snapshots or clips | Planned (the worker omits `evidence`) |
| Media storage provider and retention | To confirm ([project brief §9](project-brief.md#9-open-decisions)) |
| Endpoint returning a short-lived viewable URL | Planned |
| Alert channel beyond the app (email or messaging) | To confirm |
| Operator UI for alerts and evidence review | Planned (Musaykah) |

**Acceptance criteria**
- [x] The API rejects evidence that is not a storage reference (`data:` URIs, `..` paths). *(`backend/tests/test_events.py`)*
- [ ] Each new incident has a snapshot reference that the operator can open from the UI, through a link that expires.
- [ ] Evidence is visible only to authorised roles, and kept for the agreed retention period.
- [ ] A new incident appears in the operator UI without a manual page refresh.

## 7. Incident search

**Description.** Operators find past incidents by time, camera, type, status and review outcome.

**Key behaviour.** Filtered, paginated, newest first. Results show the possible or confirmed state.

**Status: Partial.**
- **Implemented:** `GET /v1/incidents` with `status`, `camera_id`, `event_type`, `occurred_from`, `occurred_to` and cursor pagination, plus `GET /v1/incidents/{id}`.
- **Planned:** a filter on review outcome, an endpoint to set the review outcome, text search over notes, and the search UI (Musaykah).

**Acceptance criteria**
- [x] Filters and cursor pagination return the correct incidents newest first; invalid filters return `400` or `422` in the standard error shape. *(`backend/tests/test_incidents.py`)*
- [ ] An operator can mark an incident `confirmed`, `false_alert` or `uncertain`, and filter by it.
- [ ] Search results in the UI match the API for the same filters, with times shown in PKT.

## 8. Camera health

**Description.** Show whether each camera is delivering video, and alert when one goes offline.

**Key behaviour.** The worker already logs open failures, read failures and reconnect attempts. Planned: the worker reports a heartbeat and state to the API, and the UI shows online, degraded or offline with the time the state last changed.

**Status: Planned.** Only local logging exists today.

**Acceptance criteria**
- [ ] Unplugging a camera (or stopping an RTSP stream) shows it as offline within an agreed time, and reconnecting clears it.
- [ ] A camera-offline incident is raised once per outage, not once per retry.

## 9. Registered-person recognition

**Use case (owner-approved, [decisions P1](decisions.md#approved)):** flag a registered contractor or staff member seen in an area, or at a time, they are not authorised for. The printed-QR check-in pilot is retired.

**Method (built on local branch `feature/people-identity`; not owner-approved, O7):** face matching on the zone camera's own frames.

Why this method (research, 2026-12-27):
- **Verified finding:** a badge reader, door event or face terminal records who was at the door, not who is visible in the zone. A nearby badge event is therefore never taken as the identity of the person on camera. Vendors that do tie the two (Genetec Synergis, Milestone XProtect Access, Verkada) show the door camera's picture to an operator, they do not identify the person later in the zone.
- **Verified finding:** identification from video depends heavily on face size and pose: NIST's Face in Video Evaluation (NISTIR 8173, 2017) found accuracy from about 60% to over 99% depending on camera placement and image quality.
- **Verified finding:** IEC 62676-4 (via Axis) puts recognition of a known person at about 125 px/m, identification at 250 px/m, i.e. roughly 40 px across a face. OpenCV's reference threshold for SFace (cosine) is 0.363.
- **Verified finding:** face templates are biometric, special-category data (GDPR Art. 9; ICO guidance on biometrics at work: explicit consent or another Art. 9 condition, a DPIA, and an alternative for people who refuse).
- **Estimate:** on overhead CCTV most faces will be under 40 px, so "not identified" will be the common outcome until a camera sees faces at head height.

How it works:
1. A supervisor registers a person (name, staff or contractor, 18+ and consent to the face-matching notice), enrols 1–5 photos (one face, at least 80 px wide, detector score 0.9, not matching another registered person), and gives permissions: camera, zone, days of the week, hours (overnight allowed), start and expiry (at most 366 days). Revoking is immediate. The site time zone (default Asia/Karachi) is used for days and hours.
2. Zone entry alerts exactly as before. Identity never delays, lowers or removes an alert.
3. After the alert the worker looks for faces for up to 4 s, only inside the entering person's own box, on its own thread. A face that is also inside another person's box, or two faces in one head area, is not used. It sends up to 3 face templates and one 112×112 face crop. It never receives the enrolled templates or names, and it looks for faces only while the owner has someone enrolled.
4. The API decides: **identified** (best score ≥ 0.50, a margin of 0.08 over the next person, and two agreeing views or one view ≥ 0.60), **uncertain** (resembles someone, not clearly; no name in lists, the closest person only in the review), **unknown** (a clear face of nobody registered), **no evidence** (no face, face under 40 px, people too close, track lost, model mismatch). Only identified entries get a name.
5. Permission is checked at the incident time, in the site time zone: authorised, wrong zone, outside hours, not started, expired, revoked or no permission. A recognised person who is not authorised is a **policy exception**, shown in red. Unknown and not-identified entries keep their normal alert.
6. The operator sees the status, the evidence (views, face size, similarity and next closest), the face the camera saw next to the enrolled face, and answers same person / different person / can't tell. Any answer but "same person" removes the name and the flag.
7. Console wording (2026-12-27, after NIST NISTIR 7709 / FRTE 1:N on human adjudication, the DOJ face-recognition best-practice report on automation bias, WCAG 2.2 1.4.1 and 4.1.3, and the GOV.UK Tag pattern): the four states are **Likely match**, **Unclear match**, **Unknown face** and **No face evidence**, each with its own icon and words, never colour alone; "Match rejected" after an operator says no. A machine match is never called certain: permission and policy statements read "If it is them…" and "Possible policy exception" until an operator answers "Same person". The camera's face is shown first, then the enrolled photo; the measured rate (1 of 6) is shown with every face check and on the people page.
8. Test mode (`PEOPLE_TEST_IDENTITIES_ONLY`, on by default): only people marked as authorised test identities can be registered. Retired QR records are listed without their names and can only be deleted.
9. Everything belongs to the browser profile that made it (people, faces, permissions, notes, audit). Enrolment, deletion and permissions need supervisor or admin. Every change is in an audit list without names. Deleting a person erases their name, role, templates, photos and permissions; past incidents keep their alert and snapshot and show "record deleted".

Retired QR pilot data: not deleted. People and permissions from it are still read (permissions as every day, any time, between their dates; the person must give face-matching consent before enrolment). Card, check-in-point and check-in documents are no longer read or written, except that a deleted person's card is erased. Old incident notes show "from the retired QR-card pilot" with no name. Removing the remaining documents is a separate, owner-approved step.

Measured locally on 2026-12-27 (simulated media: three Pexels warehouse clips of real people, 1280×720, real YOLO26s + ByteTrack + YuNet + SFace; enrolment from the other clips because no clip gives an 80 px enrolment face, so the enrolment gate was bypassed for this test only):
- 9 zone entries, 9 alerts (identity does not affect alerting). 7 of 9 entries yielded faces (32–66 px); 1 no face.
- Person enrolled (6 entries): 1 identified correctly (0.71), 3 uncertain, 1 unknown (missed), 1 face too small. Person not enrolled (8 entries): 0 named; 2 uncertain with the wrong closest person, shown without a name.
- **False identity assignments: 0 of 14.** Correct identifications: 1 of 6. This is a very small sample, not an accuracy figure, and "same person" across clips was judged by clothing (a red cap), not verified.
- Enrolment quality decides almost everything: the same camera views scored 0.71 against one set of enrolment crops and 0.07–0.13 against enlarged crops of the same tracks; photos of one person from one moment scored 0.81–0.93 with each other, but 0.28–0.38 across clips. A person who was not registered scored up to 0.44 against one enrolled photo (shown as uncertain, never named). Enrol from sharp, front-facing photos, and test at the real camera before relying on matches.
- Alert delay: face work adds p50 0.03 ms, max 1.6 ms to the alert thread at real speed; the identity note arrives 4.0–4.3 s after the alert.

**Acceptance criteria**
- [x] Unknown people are never named (backend tests; 0 of 14 above).
- [x] Enrolment, deletion and access to face data limited to supervisor/admin, per browser profile, and logged (backend tests).
- [ ] A real-camera test with consenting staff at the intended camera position reports correct, uncertain, unknown and false-match counts before real enrolment.
- [ ] Legal basis, notice and DPIA for face data agreed (decisions O19); website wording updated (O20).

## 10. Unattended objects

**Description.** Alert when an object (bag, box) stays in a watched area without its owner for longer than a set time.

**Key behaviour.** Detect object classes, link each object to a nearby person if possible, and alert after a stationary time without that person. The current worker detects **people only**.

**Status: Planned; needs validation.** Detection of small or partly hidden objects at our camera distances is not yet known.

**Acceptance criteria**
- [ ] An object left in a watched area longer than the set time gives one alert; an object picked up earlier gives none.
- [ ] Missed and false object alerts are measured on staged, labelled clips.

## 11. PDF and XLSX reports

**Description.** Export incident data for a period, camera or type as PDF (readable) and XLSX (data).

**Key behaviour.** Generated from stored incidents with the same filters as search. Times in PKT. The report states that detections are possible events unless reviewed.

**Status: Built.** The Reports page makes both files in the browser (`frontend/lib/report/`) from `GET /v1/incidents`; nothing is uploaded or stored. Limits: the newest 1,000 incidents of a period and snapshots for the newest 100, both stated in the report. The page is for supervisors and admins, but every operator can read the same incidents through the API.

**Acceptance criteria**
- [x] For a given filter, the PDF and XLSX contain the same incidents as the API returns.
- [x] XLSX opens in Excel with one row per incident and correct types (dates as dates).
- [ ] Reports are available only to authorised roles.

## 12. Possible fall detection

**Description.** Flag a person who appears to have fallen, as a possible event for review.

**Key behaviour.** Needs a pose model with a short temporal check, separate from the person detector. Results are always shown as "possible fall".

**Status: Planned; needs validation.** Model choice and accuracy on our camera angles are unknown, and test data must be staged with consent.

**Acceptance criteria**
- [ ] A feasibility test on staged, consented falls and non-fall movements (sitting, bending) reports detection and false-alarm rates before a design is committed.
- [ ] Each detected fall produces one incident, marked as a possible fall.
