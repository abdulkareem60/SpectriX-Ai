# Proposal: private monitoring sessions on the shared login

Status: **revision 3, approved 21 Dec 2026; implemented on branch `feature/browser-private-sessions`, not yet deployed.** Written 21 Dec 2026 against `origin/staging` at `78823d7`.

| Revision | Privacy is tied to | Status |
|---|---|---|
| 1 | Individual Firebase accounts and roles | Set aside: the account setup stays as it is |
| 2 | Each member's Firebase UID | Not possible: everyone shares one UID |
| **3** | **A server-issued browser credential**, on top of the shared login | This document |

## 0. The rule

The team keeps **one shared login** (role `supervisor`, created by `backend/scripts/create_staging_user.py`). Nothing about accounts changes.

When a browser starts monitoring, the session belongs to **that browser**. Its live feed, incidents, snapshots, preview, people count, and the Analytics and Reports built from them are shown **only in that browser**. Another browser signed in with the same login is refused, in the app and through a direct link or a direct API call. The data stays private to that browser after monitoring stops.

Every request for monitoring data has to pass **two** checks:

1. **Signed in:** a valid Firebase ID token with an operator role. This is the same check as today, and the shared login passes it in every browser.
2. **This browser:** proof that the request comes from the browser that owns the data. Only this check tells two browsers on the same login apart.

**Stored data is not changed or encrypted.** Anyone who can inspect the database today, through the Firebase console or the service-account key, can still open stored snapshots. Each record also gains a session ID and a browser ID, so a session's snapshots are easy to find there.

## 1. Current setup (unchanged from revision 2)

Today all monitoring data is shared. There is one GPU session and one LiveKit room (`spectrix-staging`) for everyone (`live/session.py`, `live/app.py`). Incidents and snapshots have no owner and are returned to any signed-in operator (`backend/app/services/incidents.py`, `services/evidence.py`, `api/routes.py`). Previews, the live event stream and notifications are keyed by camera only or go to everyone (`services/previews.py`, `services/live.py`, `services/push.py`). Events arrive with a shared worker key, so the API cannot tell which session they belong to (`security.py:88`). With the shared login, the Firebase UID is the same for everyone, so it cannot separate people either.

## 2. The browser credential

### Choice: a non-extractable signing key held by the browser

| Option | How it works | Can it be copied to another browser? | Works with our setup? |
|---|---|---|---|
| A. Random secret in browser storage, sent as a header | The server issues a secret, the browser stores it and sends it with each request | **Yes**: devtools, an extension or malicious script can read and copy it. OWASP advises against storing session identifiers in browser storage ([HTML5 Security](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html)) | Yes |
| B. HttpOnly cookie | The server sets a cookie that page scripts cannot read | Harder for scripts to copy, but still possible from devtools | **Not as deployed.** The website (`vercel.app`) and API (`onrender.com`) are different sites, so this is a third-party cookie, which Safari blocks completely ([WebKit](https://webkit.org/tracking-prevention/)). It would work only if every API call went through a Vercel proxy, including the 50-minute live stream |
| **C. Non-extractable key (recommended)** | The browser creates a key pair whose private half **cannot be exported**, registers the public half with the server, and signs a short proof for each request | **No.** The private key cannot be read or exported, even by the page itself ([MDN: CryptoKey.extractable](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable)). This is the browser pattern in the DPoP standard, which notes that stolen tokens alone are then unusable ([RFC 9449](https://rfc-editor.org/rfc/rfc9449)) | Yes: an extra header on the existing `fetch` calls (`frontend/lib/api.ts`, `frontend/lib/live.ts`), so it works across sites |

### How it works

```
Browser A (first Start, or first visit)
  crypto.subtle.generateKey(ECDSA P-256, extractable = false) → key pair kept in IndexedDB
  POST /v1/browsers  { public key }  + Firebase token + a proof signed with the new key
                                       ─▶ API stores browsers/{browser_id}
                                          browser_id = thumbprint of the public key
Every later request from A
  Authorization: Bearer <Firebase token>        (check 1: shared login, role)
  X-Browser-Proof: <signed {method, path, time, random id}>   (check 2: this browser)
                                       ─▶ API: signature valid for a registered browser_id?
                                          time within 60 s? random id not seen before?
                                          then browser_id is the caller
```

- **The proof is bound to one request.** It names the method and path, is valid for 60 seconds, and its random ID is accepted only once. A captured proof cannot be replayed for another request or later.
- **The API decides the browser ID from the signature.** The browser never sends its ID as a parameter the server trusts.
- Registration is limited per shared login (for example 20 new browsers a day), so the open login cannot be used to flood the API with registrations.
- CORS adds `X-Browser-Proof` to `allow_headers` (`backend/app/main.py:27`).

### Data model (the owner is the browser)

```
browsers/{browser_id}            public_key, created_at, last_seen_at, label ("Chrome on Windows"),
                                 recovery_code_hash, revoked_at
monitoring_sessions/{session_id} owner_browser_id, status, room, cameras, started_at, ended_at,
                                 end_reason, gpu_seconds, ingest_token_hash, ingest_expires_at
incidents/{id}                   + owner_browser_id, session_id
evidence/{id}                    + owner_browser_id, session_id      (snapshot JPEG, unencrypted as today)
zones/…                          + owner_browser_id                  (each browser's own cameras)
push_subscriptions/{id}          + owner_browser_id
previews, detections (memory)    keyed by (owner_browser_id, camera_id)
```

`owner_browser_id` is copied from the **session record**. It is never taken from the browser or the worker's message.

## 3. Starting a session and enforcing ownership

```
 Browser A                        FastAPI (single policy point)                 Modal GPU runner       LiveKit Cloud
 POST /v1/sessions  ─────────────▶ check 1 + check 2 → browser_id = A
   (token + proof)                 monitoring_sessions/S: owner_browser_id = A,
                                   room "s-<S>", ingest token T (stored hashed)
                                   ── internal call (service secret) ──────────▶ start GPU for S
 POST /v1/sessions/S/live-pass ──▶ owner == A? else 404
                                   LiveKit pass for room s-<S> only, 10 min ─────────────────────────▶ A joins s-<S>
                                                                                worker joins s-<S> ──▶
                                 ◀── events + snapshots with "Authorization: Session T"
                                   T → S → owner A: store with owner_browser_id = A
                                   live stream + notifications only to browser A
```

| Component | Enforcement |
|---|---|
| **API (FastAPI)** | Every repository read and update **requires** `owner_browser_id`, so a missing filter is a type error, not a silent leak. Another browser's object returns **404**, the same as one that does not exist. This follows OWASP's top API risk: check every object on every request ([API1:2023](https://owasp.org/API-Security/editions/2023/en/0xa1-broken-object-level-authorization/)) |
| **Incidents** | List, get, acknowledge, filters and paging are scoped to the caller's browser. Paging cursors include the owner |
| **Snapshots** | `GET /v1/evidence/{id}` checks the owner; `Cache-Control: no-store, private`; no public or signed links. They are shown as blob URLs, as today (`frontend/components/EvidenceImage.tsx`) |
| **Live feed (LiveKit)** | One room per session. Only the API issues passes, and only to the owning browser. The LiveKit identity includes the browser ID, and passes last 10 minutes; LiveKit renews them for a connected client ([tokens](https://docs.livekit.io/frontends/reference/tokens-grants/)). The GPU worker removes any participant in its room whose identity is not the owner's ([participant management](https://docs.livekit.io/reference/other/roomservice-api/)). When the session ends, the room is deleted ([room management](https://docs.livekit.io/home/server/managing-rooms/)) |
| **Live stream, preview, people count** | Registered under the caller's browser ID; each browser receives only its own events |
| **Notifications** | Subscriptions belong to the browser that created them; an incident goes only to its owner's subscriptions |
| **Analytics and Reports** | Built in the browser from the caller's own scoped data, so they can show only that browser's data. A downloaded report file is outside the app's control |
| **Monitoring status** | Shows only the caller's own session. When all GPUs are busy, other browsers see only "No GPU free right now", not whose session is running |
| **Laptop worker and relay (kept as they are)** | The laptop worker (`worker/`) still sends events with the shared worker key, so its incidents have **no owning browser**. The relay address from `CAMERA_LIVE_URLS` points at `127.0.0.1` on the camera laptop (`docs/staging.md:55`), so other computers cannot reach it. Another browser profile on **that same laptop** could still open it. How unowned records are shown is an open decision (below) |
| **Old data (kept)** | Incidents and snapshots from before this change have no owning browser. They stay in Firestore unchanged and open to database inspection. How the app shows them is the same open decision |

**What check 2 does not protect against:** a person using browser A itself, since anyone at that computer with the shared login sees A's data; malicious script running inside our own page while it is open, which can use the key but cannot copy it out; and someone with database access, by design. This is privacy **between browsers**, not proof of who a person is. The shared login stays a weak point: anyone with the password can sign in, but they reach only their own browser's data.

## 4. What happens when …

| Situation | Result |
|---|---|
| **Browser A refreshes the page, opens a new tab, or restarts** | Access continues. The key stays in A's IndexedDB, and all tabs in the same browser profile share it. Firebase keeps the shared login signed in as today |
| **A private (incognito) window or another browser profile** | It counts as a different browser: its own key, no access to A's data |
| **Monitoring stops** (Stop, or a limit: 2 min without a camera, 60 min maximum, daily GPU cap) | The room is deleted and the ingest token stops working. Incidents and snapshots **stay** and remain visible only in A |
| **Browser A loses its key** (site data cleared, private window closed, browser reinstalled, the laptop replaced; Safari also deletes a site's storage after 7 days without a visit, except for apps added to the Home Screen, see [WebKit](https://webkit.org/tracking-prevention/)) | A new key is a new browser. **The data is not lost** (it remains in the database, open to authorized database inspection) but no browser can see it in the app, **unless the recovery code is used** (below) |
| **A session is running when A is lost** | Nobody can watch it any more. It stops by itself within 2 minutes once no camera is connected, or at its limits |
| **Sign out and sign back in on the same browser profile** | See "Logout and login" below: by default **access continues**, and no recovery code is needed |
| **Browser B uses the same login meanwhile** | B sees only its own data and gets 404 for everything of A's. While A's session is running, B cannot start one (the GPU limit stays at one session); B sees only "No GPU free right now" |

### Logout and login on the same browser profile

The browser key belongs to the **browser profile**, not to the sign-in. Signing out ends the Firebase sign-in (check 1). It does **not** delete the key (check 2).

| What the person does | Old incidents and snapshots in the app | Recovery code needed? |
|---|---|---|
| Sign out, then sign in again with the shared login in the **same profile** | **Still visible.** The key is still in that profile, so both checks pass again | **No** |
| Sign out and close the browser, then come back days later in the same profile | Still visible, as long as the profile's site data was not cleared | No |
| Sign out with **"Also forget this browser"** ticked (an option on the sign-out dialog, off by default, for shared computers) | Hidden: the key is revoked on the server and deleted from the profile | **Yes**, to see them again in any browser |
| Clear the site's data or cookies, delete the profile, reinstall the browser, use a private window, or switch to another computer | Hidden: the old key is gone or out of reach | **Yes** |
| Safari, more than 7 days without opening the site (unless it was added to the Home Screen) | Hidden: Safari deletes the site's stored data ([WebKit](https://webkit.org/tracking-prevention/)) | **Yes** |
| Database inspection (Firebase console or service-account key) | Always available, whatever happens in the browser | No |

So a recovery code is needed **only when the browser profile no longer holds its key**. Logging out alone never makes it necessary. The trade-off: on a computer that several people share **in the same browser profile**, the next person who signs in with the shared login sees the earlier person's data, unless "Also forget this browser" was used. Separate browser profiles per person avoid this.

### Recovery code

When a browser registers, it shows a **one-time recovery code** (random, about 20 characters) with a "Save this" prompt. The server stores only a hash. To restore access, enter the code in a new browser. The data and sessions move to the new browser's key, the old key is revoked, and the code is replaced. Without the code, nobody can restore access in the app; the data stays available through database inspection.

## 5. Test with two browsers on the same login

**Setup:** Browser A = Chrome; Browser B = Edge, or a second Chrome profile. Both are signed into the shared staging login.

| # | Action | Expected |
|---|---|---|
| 1 | A: start monitoring and share the laptop camera | Session S belongs to A; A sees the feed |
| 2 | Walk into the zone | Incident I and snapshot E belong to A. Only A gets the live update and notification |
| 3 | A: open Incidents and the snapshot, check Analytics, export a report | All show I and E |
| 4 | B: open Dashboard, Incidents, Analytics and Reports | No sign of S, I or E; counts exclude I; the monitoring panel shows nothing of A's |
| 5 | B: paste A's incident link | "Not found" |
| 6 | B: call the API directly (`GET /v1/incidents/I`, `GET /v1/evidence/E`, the preview, `POST /v1/sessions/S/live-pass`), first with only B's Firebase token, then with B's proof as well | First: **401 `browser_proof_required`**. Second: **404** for each |
| 7 | Copy a proof header that A sent (from A's devtools) into a request from B | 401: wrong path, expired, or already used |
| 8 | B tries to join room `s-<S>` | B cannot get a pass; a participant that is not A is removed |
| 9 | A refreshes, then opens a new tab | A still sees the feed, I and E |
| 10 | A stops monitoring; repeat 3 to 6 | A still sees I and E; B still gets 404; the room no longer exists |
| 11 | Replay the session's ingest token after Stop | 401; nothing is stored |
| 12 | B presses Start while A's session is running | "No GPU free right now", with nothing about A's session. After A stops, B can start its own, and neither sees the other's incidents |
| 13 | A signs out, then signs in again in the same profile | A still sees I and E; **no recovery code asked** |
| 14 | A signs out with "Also forget this browser" ticked, then signs in again | I and E are hidden; the old key is refused (401); entering the recovery code restores them |
| 15 | A clears its site data | Same as 14: hidden until the recovery code is entered |
| 16 | B opens the direct snapshot link `GET /v1/evidence/E` in the address bar, and with `curl` using B's token and proof | 401 without proof (the address bar sends no token at all), 404 with B's proof |
| 17 | Open E in the Firebase console (authorized inspection) | The snapshot is there, unchanged, with `owner_browser_id` and `session_id` |

The same scenario runs as an **automated test**. It uses a fake shared Firebase token and two generated keys, so it needs no real browsers. It also runs a table test of **every data endpoint × {owner browser, other browser, no proof, bad proof, no token}**, so a new endpoint without an ownership check fails CI.

## 6. Phases

| Phase | Work | Tests |
|---|---|---|
| 1. Hardening | `check_revoked=True` (60 s cache), 10-minute LiveKit passes, live stream limited to 5 min | Revoked or disabled token → 401 |
| 2. Browser credential | `browsers/` collection, `POST /v1/browsers`, proof check in `security.py`, CORS header, signing helper in `frontend/lib/api.ts` and `live.ts`, registration limit | Steps 6 and 7; proof replay, wrong path and expired proof are refused |
| 3. Owned data | `owner_browser_id` on incidents, snapshots, zones, previews, live stream and notifications; owner-required repository methods; 404 for others; `monitoring_sessions/`, ingest tokens; Firestore indexes (merge the local, uncommitted `firestore.indexes.json` edits first) | Ownership table test; steps 2 to 6, 10 and 11 |
| 4. Private live sessions | API issues LiveKit passes and starts and stops sessions; Modal becomes an internal runner for **one session at a time, with today's limits** (60 min, 2 min without a camera, 3 GPU hours a day); the room is per session; the worker removes non-owners | Steps 1, 8 and 12 in the Modal lab (`live/lab_api.py`) |
| 5. Recovery and sign-out | Recovery code; sign-out keeps the key unless "Also forget this browser" is ticked | Steps 13 to 15 |
| 6. Staging check | Deploy to staging (owner's consoles), then the full two-profile test with the same login | Steps 1 to 17, recorded |

Old data, the relay and the GPU limits stay as they are.

Each phase is a separate PR into `staging`, following `CONTRIBUTING.md`. The `contracts/` changes (events use the session token; incidents add `owner_browser_id` and `session_id`) need Hania's sign-off as the event-contract owner.

## Addendum (2026-12-26): linking your own second device

Found on staging: a phone that shares its camera is a separate browser profile, so a separate owner with its own LiveKit room, and its camera never reached the laptop dashboard.

**Device link:** a device that already shows the owner's monitoring makes a one-time code (`POST /v1/browsers/links`, 10 minutes, hash only stored, 20 a day per owner). The other device enters it (`POST /v1/browsers/link`, signed by a NEW key) and that key joins the same owner: same room, session, incidents and snapshots. No other key stops working, and no recovery code moves. Without the code, another browser on the shared login still gets nothing. A linked device can be stopped on its own ("forget this browser"). A later recovery stops every key of the owner, linked ones included. UI: Settings, "Use this monitoring on another device" and "Join another device's monitoring". Tests: `backend/tests/test_device_link.py`.

## Decisions

Approved (21 Dec 2026): keep the shared login; isolate each browser profile's monitoring data in the app; keep authorized database access to stored snapshots; keep old data, the relay and the GPU limits as they are.

Also confirmed (21 Dec 2026):

1. A **non-extractable browser key** (option C), checked on every monitoring-data request in addition to the shared login. All tabs of one profile share it.
2. **Sign-out keeps the browser key**, so signing back in on the same profile restores access with no recovery code. An optional "Also forget this browser" box is offered for shared computers.
3. A **recovery code** is shown once when a browser registers.
4. **Zones belong to each browser's cameras.**
5. **Records with no owning browser** (old data and laptop-worker incidents) are **hidden in every browser** and available only through database inspection.
