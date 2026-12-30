# Decisions

What has been decided, what the code currently does, and what is still open. Feature status is in [status.md](status.md).

**Audited 2026-12-26.** Sources searched: `docs/`, `README.md`, `CONTRIBUTING.md`, commit messages, PRs #1–#7 (descriptions, reviews, comments), GitHub issues (none) and the `main` ruleset.

## Categories

| Category | Means | Not enough on its own |
|---|---|---|
| **Approved** | The owner (Abdul Kareem) explicitly approved **this exact decision**, in words that can be quoted, with a date | A proposal's "Decisions" section, a doc labelled "Agreed", a teammate's PR review, or code that implements it |
| **Adopted in code or config** | The code or a GitHub setting does it today. Current behaviour, not a requirement; can be changed | — |
| **Open** | Undecided. Rows documented as "Agreed" by the team but never explicitly approved by the owner are here, marked "confirm" | — |

Rules: research findings and proposals are never requirements until approved here. Never delete a row: mark it **Superseded** and add the new one. Do not ask the owner again about an **Approved** row.

## Approved

When the owner approves a decision, add it here with the quote, date and where it was said (chat, PR comment, commit).

| # | Decision | Date | Owner's words | Where |
|---|---|---|---|---|
| P2 | Weapon detection model for the staging integration: **ECE Connect T1** (`ECE-Software/connect-t1-weapon-fp32`, pinned at `c7a093b`, SHA-256 `d300e36b…26935068`), the model Hania used; keep the feature off on staging while results are unreliable. Licence (AGPL in the file's metadata) stays open under O8 | 2026-12-30 | "Hania confirmed the weapon model is ECE Connect T1 (ECE-Software/connect-t1-weapon-fp32). Use this model for the integration, not tinylens. Pin its exact version, verify its input/output and four classes against Hania’s decoder, then complete the live worker → API → incident → alert wiring. Test weapon and non-weapon footage before enabling staging alerts; keep the feature off if results are unreliable. Production unchanged." | Owner's answer to Claude Code, 2026-12-30 |
| P1 | First Registered People use case: flag a registered contractor or staff member seen in an area, or at a time, they are not authorised for. The QR-card check-in pilot (C10) is retired | 2026-12-27 | "I have chosen the first Registered People use case: detect when a registered contractor or staff member appears in an area, or at a time, for which they are not authorised. The existing QR-card/check-in workflow is not the product direction." | Owner's task message to Claude Code, 2026-12-27 |

## Audit of the former A-rows (2026-12-26)

| Old | Decision | Evidence found | Why it is not "Approved" | Now |
|---|---|---|---|---|
| A1 | Scope: the 12 features | project-brief §2 labels it "Agreed" ("decided by the team") | Team label, no owner approval of the exact list | O14 |
| A2 | Stack versions | project-brief §4 "Agreed" rows; pins in `backend/requirements.txt`, `worker/requirements.txt`, `frontend/package.json` | Brief label; and the code already differs from it (see C1) | C1 |
| A3 | No video in Firestore | project-brief §3; `backend/app/repositories/firestore.py` | Brief statement; code behaviour | C2 |
| A4 | Detections shown as *possible* until reviewed | project-brief §8; `review_outcome` in `backend/app/schemas/incidents.py`; "possible" wording in the help dialog, reports page and live tile | Brief statement; partly in code | C3 |
| A5 | Contract changes need a reviewed PR approved by Abdul Kareem + affected owner | project-brief §5, CONTRIBUTING | Process text, not enforced by GitHub (no code-owner rule) | O15 |
| A6 | `main` via PR with 1 approval, merge commit only, sync by merge not rebase | Ruleset "Protect main": active since 2026-11-08, rules `deletion`, `non_fast_forward`, `pull_request` with 1 required approval, **all merge methods allowed** | The ruleset is configuration. "Merge commit only" and "merge not rebase" are CONTRIBUTING text only | C4 + O16 |
| A7 | One shared login; monitoring data private to the browser profile | [member-accounts proposal](proposals/member-accounts.md#decisions) says "Approved (21 Dec 2026)"; implemented in `71fd2b5` | The proposal's own Decisions section, written in the same change that implemented it (author `app-developers1`, co-authored by Claude). No quote from the owner | C5 |
| A8 | Non-extractable browser key; sign-out keeps it; "forget this browser"; recovery code | Same proposal "Also confirmed (21 Dec 2026)"; endpoints in README | Same as A7 | C5 |
| A9 | Zones per browser; records with no owner hidden everywhere | Same proposal | Same as A7 | C5 |
| A10 | Database access to snapshots, old data, relay and GPU limits unchanged | Same proposal | Same as A7 | C5 |
| A11 | Display name SpectriX Ai; old identifiers kept until a migration | README note; commit `e26c86e` (2026-11-21) | A commit, not an approval | C6 + O9 |

Teammate reviews found (Hania approved PRs #1, #3, #4, #5) are code reviews of those PRs. They are not owner approvals of the decisions inside them.

## Adopted in code or config

| # | Current behaviour | Since | Evidence | Notes |
|---|---|---|---|---|
| C1 | Stack: FastAPI 0.162.2, firebase-admin 7.7.0, Ultralytics 8.4.210, PyTorch 2.15.0, `opencv-python` 5.0.0.93, Next.js 16.4.6, React 19.3.0, Firebase JS 13.4.0, Tailwind 4.3.3, TypeScript `^5` | 2026-11-08 onwards | requirement and package files | Differs from the brief: `worker/requirements.txt` uses `opencv-python` (only the CI test set uses `-headless`); TypeScript is 5, not the brief's 6.0 |
| C2 | **Video** (streams, clips) is never stored by the API or Firestore. Live video goes browser → LiveKit; the laptop relay is local. **Still snapshots** are stored: each alert's JPEG (size-capped) is a document in Firestore `evidence/{camera_id}__{event_id}` (`staging_evidence` on staging). The latest **preview** frame per camera is kept in API memory only | snapshots by 2026-12-21 | `backend/app/repositories/firestore.py` (lines 4–6, 163–168), `backend/app/services/evidence.py`; [staging.md](staging.md) | The contract allows a `clip` reference, but nothing produces one. Snapshot retention is open (O4) |
| C3 | Incidents carry `review_outcome` separate from `status`; the UI uses "possible" wording in places | 2026-11-08 | see A4 row | Setting `review_outcome` from the UI is not built ([requirements §7](requirements.md#7-incident-search)) |
| C4 | `main`: PR with 1 approval, no deletion, no force-push (ruleset, no bypass) | 2026-11-08 | GitHub ruleset API | Squash and rebase merges are still **allowed** by the ruleset |
| C5 | Private monitoring per browser profile on one shared login: non-extractable P-256 key, `X-Browser-Proof` on each request, sign-out keeps the key, "forget this browser", recovery code shown once, zones per browser, unowned records hidden in every browser, database access to snapshots unchanged, relay and GPU limits unchanged | 2026-12-21 | commits `71fd2b5`, `ec64630`; README endpoint table; `backend/tests/test_browser_privacy.py` | Proposal claims approval; owner confirmation not recorded. Two-browser staging test not recorded ([status](status.md)) |
| C6 | Display name SpectriX Ai; `nigah_worker`, `NIGAHSENSE_*`, `demo-nigahsense` and the repo URL unchanged | 2026-11-21 | commit `e26c86e`, README | Migration timing: O9 |
| C7 | Default detector YOLO26s + ByteTrack (`fuse_score` off), every frame processed | 2026-11-14 | [accuracy-evaluation](accuracy-evaluation.md#current-results), commit `aeae9f0`; Hania approved PR #3 containing it | Chosen on 2 recorded clips only |
| C8 | Shared staging on free plans: Vercel Hobby, Render Free, Firebase Spark | 2026-11-29 | [staging.md](staging.md), commits `04fec9d`, `22df25c` | PR #6 was closed; the commits reached `staging` directly |
| C9 | Live monitoring through LiveKit Cloud + one Modal GPU: 60 min per session, stop after 2 min without a camera, 3 GPU hours a day | 2026-12-18 | [live/README.md](../live/README.md), `live/session.py` | From the Phase 0 trial |
| C10 | **Superseded by P1 and C14** (when merged). Registered People pilot (printed QR card, one camera and zone, no face data; a match is a hint and never delays an alert) | 2026-12-24 | commits `15c2b75`, `265f098` | Still what `staging` runs until C14 is merged. Not tested on a real camera |
| C14 | Registered People by **face matching on the zone camera** (OpenCV YuNet + SFace): the worker samples the entering person's own face for 4 s after the alert; the API compares with enrolled templates and checks permission (camera, zone, days, hours, start, expiry) in the site time zone. Identified / uncertain / unknown / no evidence stay distinct; only a clear match is named | 2026-12-27 | Local branch `feature/people-identity` (**not pushed**); [requirements §9](requirements.md#9-registered-person-recognition) | Method chosen by Claude Code under P1, **not owner-approved** (O7). Biometric data: consent and DPIA needed (O19). Not tested on a real camera |
| C11 | Zone-entry incidents per person, with these rule behaviours and limits (below) | 2026-12-24 | `worker/nigah_worker/rules.py`, `worker/tests/test_rules.py`, commit `19fdedc` | See "C11 in detail" |
| C12 | Staging Render API deploys by hand (auto-deploy off) | 2026-12-24 | [render.yaml](../render.yaml) | Whether the service exists is unverified |
| C13 | Phone/laptop alerts use Web Push (VAPID) | 2026-12-20 | commit `5a1385c` | Real-device test not recorded |

### C11 in detail: what the rule does, and where it can be wrong

Tested with **scripted tracks** in `worker/tests/test_rules.py` (CI green on `fa7df97`). Scripted tests check the rule, not the real tracker.

| Behaviour | Test |
|---|---|
| Two people entering together get two incidents | `test_two_people_entering_together_are_two_incidents` |
| A second person 0–29 s later gets their own incident | `test_a_second_person_seconds_later_gets_their_own_incident` |
| The **same track ID** returning within 30 s joins its incident, no new notification | `test_reentry_within_cooldown_joins_the_open_incident`, `test_two_people_taking_turns_each_keep_their_own_incident` |
| A new track ID appearing in the same place within the hand-over time, never seen alongside the lost one, joins the lost one's incident | `test_a_track_number_change_while_standing_inside_does_not_alert_again` |
| That hand-over is refused if the position, timing or "seen together" checks fail | `test_a_track_number_change_never_hides_another_person` |

Known limits, so the claim is **not** "every person always gets exactly one incident":
- **Extra alerts:** a person the tracker loses for longer than the hand-over time, or finds elsewhere, alerts again (`rules.py` "Known limit"). Seen on staging on 2026-12-20: one person got four track IDs and four alerts (`test_an_unknown_track_id_alerts_even_if_it_might_be_the_same_person`).
- **Missed separate alert (inference from the rule, not measured):** if person A vanishes and person B appears in the same spot within the hand-over time, and A is never seen again next to B, B joins A's incident and gets no notification of their own.
- **Tracker ID swaps:** if the tracker gives B the ID that A had, the rule treats B as A. The rule cannot detect this; only tracking quality reduces it.
- Accuracy of these behaviours on a live camera has not been measured ([accuracy-evaluation](accuracy-evaluation.md)).

## Open (undecided)

| # | Question | Notes |
|---|---|---|
| O1 | Accuracy targets per metric | After a wider baseline ([accuracy-evaluation](accuracy-evaluation.md#targets)) |
| O2 | Camera hardware and test footage source | project-brief §9 |
| O3 | GPU for production (local or cloud) | Staging uses Modal T4 (C9) |
| O4 | Media storage provider and **snapshot retention** | Snapshots are in Firestore today (C2); no retention set |
| O5 | Alert channel beyond the app (email, messaging) | Web Push exists (C13) |
| O6 | Production hosting and deployment method | project-brief §9 |
| O7 | Face recognition and fall-detection models | Face matching for Registered People is built on a local branch (C14), not approved; fall detection not built |
| O8 | Is Ultralytics' AGPL-3.0 licence acceptable? | project-brief §4. Also covers the weapon model (P2): its card says Apache-2.0 but the file's metadata says Ultralytics 8.4.171, AGPL-3.0; its training data's licence is unknown (2026-12-30) |
| O9 | When to migrate the old `nigah*` identifiers | C6 |
| O10 | Make CI a required check on `main`; add frontend CI | CONTRIBUTING: "until an admin adds them" |
| O11 | Merge PR #7 (`staging` → `main`) | Needs a reviewer |
| O12 | What to do with `feature/closed-loop-response` | Not reviewed, no CI run |
| O13 | Priorities after 2026-12-26 | Proposals in [status.md](status.md#next-three-priorities-proposed-not-approved) |
| O14 | Confirm the 12-feature scope (former A1) | Documented as team-agreed in the brief |
| O15 | Confirm the contract-change rule (former A5) | Documented in brief and CONTRIBUTING; not enforced |
| O16 | Confirm "merge commit only, merge not rebase" (former A6) | Ruleset still allows squash and rebase |
| O17 | Long-term Registered People approach | **Superseded** by P1 (use case) and O7/C14 (method) |
| O19 | Face data rules before real people are enrolled: legal basis and consent text, DPIA, retention of face crops, who may enrol | Biometric data is special-category (GDPR Art. 9; ICO guidance); Pakistan's data-protection bill is a draft |
| O20 | ~~Public website says "No face recognition"~~ **Resolved 2026-12-27 (`9f8d355`)**: copy now says "No face recognition by default", lists the staff face check as *In development*, tested with test identities only, and gives the 1-of-6 rate | Copy change only; no owner decision needed |
| O18 | Confirm private monitoring per browser profile (former A7–A10) | Implemented as C5; the proposal's "Approved" line is not an owner approval record |
