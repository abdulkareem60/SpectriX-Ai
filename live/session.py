"""Shared monitoring session for the staging dashboard: one GPU for the whole team, with limits that do not depend on
anyone remembering to stop it. Also the LiveKit join passes and the camera identity rules.

`store` is a modal.Dict (or a plain-dict stand-in in tests). Keys: "session" (the one current session), "beat" (worker heartbeat),
"stop" (a stop request, tied to one session id) and "used-<date>" (GPU seconds that day).
"""
import asyncio, re, time, uuid
from datetime import UTC, datetime

SESSION_S, IDLE_S, DAILY_S, START_S, LOST_S, DOWN_S = 60 * 60, 120, 3 * 3600, 300, 180, 45


ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def person(email: str | None, uid: str) -> str:
    """Short readable name for a signed-in user, from the email's local part (or the user ID)."""
    base = re.sub(r"[^a-z0-9]+", "-", (email or "").split("@")[0].lower()).strip("-")[:16]
    return base or re.sub(r"[^a-z0-9]", "", uid.lower())[:8] or "user"


def device_id(raw) -> str:
    """The browser's own ID (6 hex characters kept in its localStorage), or "" when missing."""
    return re.sub(r"[^a-f0-9]", "", str(raw or "").lower())[:6]


def camera_identity(camera_id: str, who: str, device: str) -> str:
    """LiveKit identity of a camera device: `<camera_id>.<who>-<device>`. The camera ID decides zones and incidents;
    the device part keeps a laptop and a phone of the same person apart."""
    return f"{camera_id}.{who}-{device}" if device else f"{camera_id}.{who}"


def viewer_identity(who: str, device: str) -> str:
    return f"view.{who}-{device}" if device else f"view.{who}"


def camera_of(identity: str, allowed) -> str | None:
    """The dashboard camera a LiveKit participant publishes as, or None if it is not an allowed camera."""
    cam, dot, _rest = identity.partition(".")
    return cam if dot and ID.match(cam) and cam in allowed else None


def make_token(who: str, room: str, publish: bool, data: bool = False) -> str:
    """LiveKit join pass. Only the monitor gets `data`: LiveKit itself refuses data (alerts, boxes, status) from every other
    participant, so a viewer cannot forge an alert. Everyone else may set their own attributes (their clock offset)."""
    import datetime
    from livekit import api
    return (api.AccessToken().with_identity(who).with_ttl(datetime.timedelta(hours=2))
            .with_grants(api.VideoGrants(room_join=True, room=room, can_subscribe=True, can_publish=publish, can_publish_data=data, can_update_own_metadata=not data)).to_jwt())


def used_today(store, now=None): return store.get("used-" + datetime.fromtimestamp(now or time.time(), UTC).strftime("%Y-%m-%d"), 0)


def current(store, now=None) -> dict:
    """What the page shows. Monitoring is claimed only while the worker keeps reporting."""
    now = now or time.time(); s = store.get("session"); b = store.get("beat") or {}
    if not s:
        last = store.get("last") or {}
        return {"state": "off", "text": "Monitoring is off." + (f" Last session: {last['last']}." if last else "")} | last
    age = now - b["at"] if b.get("id") == s["id"] else None
    if age is None:
        if now - s["started"] > START_S: return {"state": "failed", "text": "The GPU did not start. Select Start monitoring to try again.", "id": s["id"], "dead": True}
        return {"state": "starting", "text": f"Starting the GPU, {round(now - s['started'])} s so far. It usually takes about a minute.", "id": s["id"]}
    if age > LOST_S: return {"state": "failed", "text": "The worker stopped responding. Select Start monitoring to try again.", "id": s["id"], "dead": True}
    if age > 15: return {"state": "reconnecting", "text": "The worker is not responding. Nothing is being monitored right now.", "id": s["id"]}
    if (store.get("stop") or {}).get("id") == s["id"]: return {"state": "stopping", "text": "Stopping…", "id": s["id"]}
    left = max(0, round((s["until"] - now) / 60)); live = b.get("live", 0)
    return {"state": "monitoring" if live else "waiting", "id": s["id"], "text": (f"Monitoring {live} camera{'s' * (live != 1)}" if live else "GPU ready, but no camera is connected. It stops after 2 minutes without one")
            + f". Started by {s['by']}, stops in {left} min at the latest."}


def start(store, by: str, spawn) -> dict:
    now = time.time(); c = current(store, now)
    if c.get("dead"): store.pop("session", None)
    if DAILY_S - used_today(store, now) < 60: return {"state": "limit", "text": "Today's GPU limit is used up. It resets at 00:00 UTC."}
    s = {"id": uuid.uuid4().hex[:12], "by": by, "started": now, "until": now + min(SESSION_S, DAILY_S - used_today(store, now))}
    # put(skip_if_exists) is atomic, so two people pressing Start together still get one GPU
    if store.put("session", s, skip_if_exists=True):
        try: spawn(s)
        except Exception: store.pop("session", None); raise
    return current(store)


def stop(store, by: str) -> dict:
    s = store.get("session")
    if s: store["stop"] = {"id": s["id"], "by": by, "at": time.time()}
    return current(store)


async def serve(store, s: dict, worker, idle_s: float = IDLE_S, beat_s: float = 2.0, down_s: float = DOWN_S) -> str:
    """Runs next to the connected worker until a reason to stop appears. Returns the reason."""
    t0, idle_from, down_since, reason = time.time(), time.time(), None, None
    day = "used-" + datetime.fromtimestamp(t0, UTC).strftime("%Y-%m-%d"); before = store.get(day, 0)
    try:
        while not reason:
            now, st = time.time(), worker.status(); live = sum(c["live"] for c in st["cameras"].values())
            if live: idle_from = now
            down_since = None if worker.connected else (down_since or now)  # a brief LiveKit reconnect is normal; only a long outage ends the session
            await asyncio.to_thread(store.put, "beat", {"id": s["id"], "at": now, "live": live, "status": st})
            worker.send("status", st, True)
            stop_req, cur = await asyncio.to_thread(store.get, "stop"), await asyncio.to_thread(store.get, "session")
            if stop_req and stop_req["id"] == s["id"]: reason = f"stopped by {stop_req['by']}"
            elif not cur or cur["id"] != s["id"]: reason = "replaced by another session"
            elif now > s["until"]: reason = "time limit reached"
            elif now - idle_from > idle_s: reason = "no camera connected"
            elif down_since and now - down_since > down_s: reason = "lost the connection to LiveKit"
            else: await asyncio.sleep(beat_s)
        return reason
    finally:
        store[day] = before + time.time() - t0
        cur = store.get("session")
        if cur and cur["id"] == s["id"]: store.pop("session", None)
        store["last"] = {"last": reason or "worker error", "ended": time.time()}
