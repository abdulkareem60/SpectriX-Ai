"""The response loop: an alert is announced, someone answers it or it escalates, and the outcome is recorded.

    opened -> notified (responders) -> acknowledged by <device> -> resolved (confirmed / false alert / uncertain)
                                    -> nobody by the deadline: escalated to every device, repeated, then "unanswered"

The same loop carries two incidents that the API raises itself: `sos` (a person pressed the button) and
`monitoring_stopped` (a camera that was being analysed went silent), because a system that has stopped watching must
say so rather than look calm.

What survives a restart: the deadline is a field of the incident, and a session records which cameras have sent
frames, so a new process reads both back (`_restore`). In between, deadlines are kept in memory: asking Firestore every
second would use up its free quota. That assumes ONE API process, as the previews and the live hub already do. While
the process is asleep or down nothing escalates; overdue deadlines are handled as soon as it is back.
"""

import logging
import secrets
import threading
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from ..browsers import BrowserPrincipal, BrowserRegistry
from ..errors import ApiError
from ..repositories.base import IncidentRepository
from ..schemas.events import EvidenceRef
from ..schemas.incidents import (
    DrillResult,
    Incident,
    IncidentType,
    Location,
    SosRequest,
    TimelineEntry,
)
from ..schemas.push import StoredSubscription
from . import drill
from .evidence import EvidenceService, evidence_uri
from .incidents import INCIDENT_ID_RE, incident_id_for, utcnow
from .live import LiveHub
from .previews import PreviewStore
from .push import PushService
from .sessions import SessionRegistry

log = logging.getLogger(__name__)

# After the first deadline the alert is repeated after these multiples of ESCALATION_SECONDS, then marked unanswered.
REPEAT_AFTER = (2, 4)
RESTORE_EVERY = 600.0  # re-read stored deadlines this often, in case one was missed
RESTORE_RETRY = 10.0
RESTORE_GRACE = 60.0  # after a restart, how long a camera has to send its next frame before it counts as stopped
SOS_PICTURE_MAX_AGE = 30.0  # an older picture says nothing about now
MAX_RECEIPTS = 2000  # the oldest are forgotten first; a late receipt is then ignored
QUIET_SECONDS = 15.0  # frames still arriving after a deliberate stop do not start the watch again


@dataclass
class Watch:
    """A camera whose frames should be arriving."""

    owner_id: str
    camera_id: str
    session_id: str
    last_seen: float  # monotonic
    last_seen_at: datetime
    stopped: str | None = None  # the incident raised for this silence
    problem: str | None = None  # frozen, dark or covered: frames arrive but show nothing (drill.PICTURE_PROBLEMS)


@dataclass
class Receipt:
    incident_id: str
    owner_id: str
    browser_id: str | None
    sent_at: datetime


@dataclass
class ResponseState:
    """What one API process holds between requests. Everything in it can be rebuilt from storage."""

    lock: threading.Lock = field(default_factory=threading.Lock)
    due: dict[str, tuple[str, datetime]] = field(default_factory=dict)  # incident id -> (owner, deadline)
    watches: dict[tuple[str, str], Watch] = field(default_factory=dict)  # (owner, camera)
    quiet: dict[tuple[str, str], float] = field(default_factory=dict)  # (owner, camera or session id) -> until
    drills: dict[tuple[str, str], tuple[str, str]] = field(default_factory=dict)  # (owner, camera) -> (drill id for the worker, incident id)
    receipts: dict[str, Receipt] = field(default_factory=dict)  # oldest first
    restored: bool = False
    next_restore: float | None = None  # monotonic; None: at the next tick
    submit: Callable[..., object] | None = None

    def run(self, fn: Callable[..., object], *args: object) -> None:
        """Off the timer's thread, so one slow push service cannot delay another team's escalation."""
        if self.submit is None:
            self.submit = ThreadPoolExecutor(max_workers=4, thread_name_prefix="response").submit
        self.submit(fn, *args)


class ResponseService:
    def __init__(self, incidents: IncidentRepository, push: PushService, hub: LiveHub, browsers: BrowserRegistry, previews: PreviewStore,
                 evidence: EvidenceService, sessions: SessionRegistry, state: ResponseState, escalation_seconds: int = 30,
                 stale_seconds: int = 15, clock: Callable[[], datetime] = utcnow, monotonic: Callable[[], float] = time.monotonic) -> None:
        self._incidents, self._push, self._hub, self._browsers, self._previews = incidents, push, hub, browsers, previews
        self._evidence, self._sessions, self._state = evidence, sessions, state
        self._after, self._stale, self._clock, self._mono = escalation_seconds, stale_seconds, clock, monotonic

    # ------------------------------------------------------------ storing and telling dashboards
    def _publish(self, incident: Incident, outcome: str) -> None:
        self._hub.publish("incident", {"outcome": outcome, "event_id": incident.first_event_id, "incident": incident.model_dump(mode="json")},
                          owner_id=incident.owner_id)

    def _track(self, incident: Incident) -> None:
        with self._state.lock:
            if incident.escalate_at is None or incident.owner_id is None:
                self._state.due.pop(incident.id, None)
            else:
                self._state.due[incident.id] = (incident.owner_id, incident.escalate_at)

    def _change(self, incident_id: str, owner_id: str, change: Callable[[Incident, datetime], dict | None], outcome: str) -> Incident | None:
        """Atomically apply `change` (None: leave it as it is). Returns the incident only if it changed."""
        done = False

        def mutate(current: Incident) -> Incident:
            nonlocal done
            now = self._clock()
            fields = change(current, now)
            done = fields is not None  # assigned on every call: a transaction may run this more than once
            return current if fields is None else current.model_copy(update={**fields, "updated_at": now})

        incident = self._incidents.update(incident_id, owner_id, mutate)
        if incident is None:
            with self._state.lock:
                self._state.due.pop(incident_id, None)
            return None
        self._track(incident)
        if not done:
            return None
        self._publish(incident, outcome)
        return incident

    # ------------------------------------------------------------ announcing
    def opened(self, incident: Incident) -> None:
        """A new incident: start its deadline and tell the first line. Everyone, for an SOS."""
        self._track(incident)
        self._announce(incident, everyone=incident.event_type == "sos")

    def _announce(self, incident: Incident, everyone: bool) -> None:
        if incident.owner_id is None:
            return
        extra = {k: v for k, v in (("level", incident.escalation_level), ("by", incident.raised_by_label)) if v}
        try:
            members = {m.browser_id: m for m in self._browsers.members(incident.owner_id)}
        except Exception:  # noqa: BLE001 - better one alert too many than none
            log.exception("team of %s could not be read", incident.id)
            members = None

        def wanted(sub: StoredSubscription) -> bool:
            if sub.browser_id is None or members is None:
                return True
            member = members.get(sub.browser_id)
            if member is None or sub.browser_id == incident.raised_by_browser:
                return False  # removed from the team, or the person who is asking for help
            return everyone or member.role == "responder"

        def receipt(sub: StoredSubscription) -> str:
            token = secrets.token_urlsafe(16)
            with self._state.lock:
                while len(self._state.receipts) >= MAX_RECEIPTS:
                    del self._state.receipts[next(iter(self._state.receipts))]
                self._state.receipts[token] = Receipt(incident.id, incident.owner_id, sub.browser_id, self._clock())
            return token

        delivery = self._push.notify_incident(incident, wanted, receipt, **extra)
        if delivery is None:
            return
        self._change(incident.id, incident.owner_id, lambda i, now: {"timeline": [*i.timeline, TimelineEntry(
            at=now, kind="notified", devices=delivery.sent, failed=delivery.failed, detail=None if everyone else "responders")]}, "notified")

    def delivered(self, token: str) -> None:
        """A device reports that it showed a notification: proof of delivery, unlike the push service's "accepted".
        Each token counts once, and each device once per incident."""
        with self._state.lock:
            receipt = self._state.receipts.pop(token, None)
        if receipt is None:
            return
        member = next((m for m in self._browsers.members(receipt.owner_id) if m.browser_id == receipt.browser_id), None)
        label = member.name if member else "A device"

        def change(i: Incident, now: datetime) -> dict | None:
            if any(t.kind == "delivered" and t.by == label for t in i.timeline):
                return None
            ms = drill.ms_between(receipt.sent_at, now)
            fields: dict = {"timeline": [*i.timeline, TimelineEntry(at=now, kind="delivered", by=label, ms=round(ms))]}
            if i.event_type == "drill" and drill.state_of(i.checks, "phone") in ("pending", "failed"):
                fields["checks"] = drill.settle(i.checks, "phone", "passed", ms, f"Shown on {label}")
            return fields

        self._change(receipt.incident_id, receipt.owner_id, change, "delivered")

    # ------------------------------------------------------------ answering
    def answered(self, incident: Incident) -> None:
        """After an acknowledgement: end the deadline and show everyone who is responding."""
        self._track(incident)
        self._publish(incident, "acknowledged")

    def tell_answered(self, incident: Incident, by_browser: str) -> None:
        """Replaces the alert on the other phones, so two people do not both go, and the person who pressed SOS knows."""
        self._push.notify_incident(incident, lambda s: s.browser_id != by_browser, kind="answered", by=incident.acknowledged_by_label,
                                   cancelled=any(t.kind == "cancelled" for t in incident.timeline))

    def resolve(self, incident_id: str, browser: BrowserPrincipal, user_id: str, outcome: str, note: str | None) -> tuple[Incident, bool]:
        """Close the loop with what was found. Returns the incident and whether this call was the one that closed it.
        Closing an incident nobody answered also counts as answering it. The person who pressed SOS may close it, which
        is how they cancel it."""
        label = self._browsers.active(browser.browser_id).name

        def change(i: Incident, now: datetime) -> dict | None:
            if i.resolved_at is not None:
                return None
            cancelled = i.raised_by_browser == browser.browser_id
            fields = {"review_outcome": outcome, "resolved_at": now, "resolved_by_label": label, "escalate_at": None,
                      "location": None,  # where a person was is needed only while someone may still have to go there
                      "timeline": [*i.timeline, TimelineEntry(at=now, kind="cancelled" if cancelled else "resolved", by=label, detail=(note or "").strip() or None)]}
            if i.status == "new":
                fields |= {"status": "acknowledged", "acknowledged_at": now, "acknowledged_by": user_id,
                           "acknowledged_by_browser": browser.browser_id, "acknowledged_by_label": label}
            if i.event_type == "drill":
                fields |= drill.answered(i, now, label)
            return fields

        changed = self._change(incident_id, browser.owner_id, change, "resolved") if INCIDENT_ID_RE.match(incident_id) else None
        if changed is not None:
            if changed.event_type == "monitoring_stopped":  # dealt with: stop showing the camera as silent, unless its picture is still bad
                with self._state.lock:
                    self._state.watches = {k: w for k, w in self._state.watches.items() if w.stopped != incident_id or w.problem}
            return changed, True
        existing = self._incidents.get(incident_id, browser.owner_id) if INCIDENT_ID_RE.match(incident_id) else None
        if existing is None:
            raise ApiError(404, "incident_not_found", "Incident not found.")
        return existing, False

    # ------------------------------------------------------------ incidents the API raises
    def _raise(self, incident_type: IncidentType, owner_id: str, key: str, event_id: str, occurred_at: datetime, camera_id: str,
               picture: tuple[bytes, datetime] | None, **fields: object) -> tuple[Incident, bool]:
        now = self._clock()
        incident_id = incident_id_for(key, owner_id)
        refs = []
        if picture is not None and camera_id:
            image, captured_at = picture
            try:
                self._evidence.put(camera_id, event_id, image, captured_at, owner_id, fields.get("session_id"))
                refs = [{"kind": "snapshot", "uri": evidence_uri(camera_id, event_id), "captured_at": captured_at}]
            except Exception:  # noqa: BLE001 - a call for help never fails because of its picture
                log.exception("picture for %s could not be stored", incident_id)
        new = Incident.model_validate({
            "id": incident_id, "event_type": incident_type, "camera_id": camera_id, "occurred_at": occurred_at, "last_event_at": occurred_at,
            "first_event_id": event_id, "evidence": refs, "created_at": now, "updated_at": now, "owner_id": owner_id,
            "escalate_at": now + timedelta(seconds=self._after) if self._after else None,
            "timeline": [TimelineEntry(at=now, kind="opened", by=fields.get("raised_by_label"))], **fields})
        record = {"event_id": event_id, "occurred_at": occurred_at, "received_at": now}
        incident, outcome = self._incidents.ingest(incident_id, event_id, record, lambda existing: existing or new)
        if outcome == "created":
            self._track(incident)
            self._publish(incident, "created")
        return incident, outcome == "created"

    def sos(self, browser: BrowserPrincipal, body: SosRequest) -> tuple[Incident, bool]:
        label = self._browsers.active(browser.browser_id).name
        found = self._previews.newest(browser.owner_id, body.camera_id)
        if found is not None and found[1].age_seconds() > SOS_PICTURE_MAX_AGE:
            found = None
        camera_id = found[0] if found else body.camera_id or ""
        picture = (found[1].image, found[1].captured_at or found[1].received_at) if found else None
        return self._raise("sos", browser.owner_id, f"sos:{browser.browser_id}:{body.client_id}", str(body.client_id), self._clock(), camera_id, picture,
                           raised_by_label=label, raised_by_browser=browser.browser_id, message=(body.message or "").strip() or None, location=body.location)

    def sos_location(self, incident_id: str, browser: BrowserPrincipal, location: Location) -> Incident:
        """A position that arrived after the SOS (GPS can take many seconds, and the SOS never waits for it)."""
        def change(i: Incident, _now: datetime) -> dict | None:
            return {"location": location} if i.raised_by_browser == browser.browser_id and i.resolved_at is None else None

        changed = self._change(incident_id, browser.owner_id, change, "located") if INCIDENT_ID_RE.match(incident_id) else None
        if changed is None:
            raise ApiError(404, "incident_not_found", "No open SOS from this device.")
        return changed

    # ------------------------------------------------------------ proof drill (docs/proof-drill.md)
    def start_drill(self, browser: BrowserPrincipal, camera_id: str) -> tuple[Incident, bool]:
        """Test the chain from the camera to a person. A camera that is not being watched fails at once."""
        label, key = self._browsers.active(browser.browser_id).name, (browser.owner_id, camera_id)
        with self._state.lock:
            running = self._state.drills.get(key)
            watch = self._state.watches.get(key)
            age = None if watch is None else self._mono() - watch.last_seen
            problem = watch.problem if watch else None
        if running is not None:
            incident = self._incidents.get(running[1], browser.owner_id)
            if incident is not None and incident.resolved_at is None:
                return incident, False
        now, drill_id = self._clock(), str(uuid.uuid4())
        checks, over = drill.new_checks(), True
        if watch is None or age > self._stale:
            checks = drill.settle(checks, "camera", "failed", detail="This camera is not being watched. Start monitoring first.")
        elif problem:
            checks = drill.settle(drill.settle(checks, "camera", "passed", age * 1000), "picture", "failed", detail=drill.PICTURE_PROBLEMS[problem])
        else:
            checks = drill.settle(drill.settle(checks, "camera", "passed", age * 1000), "picture", "passed")
            over = False
        # The stored deadline ends a drill that no worker answers, even if this process restarts.
        fields = drill.finished(checks, now) if over else {"checks": checks, "escalate_at": now + timedelta(seconds=drill.DETECTOR_SECONDS)}
        incident, _ = self._raise("drill", browser.owner_id, f"drill:{drill_id}", drill_id, now, camera_id, None, raised_by_label=label, **fields)
        if not over:
            with self._state.lock:
                self._state.drills[key] = (drill_id, incident.id)
        return incident, True

    def drill_for(self, owner_id: str | None, camera_id: str) -> str | None:
        """The drill the worker of this camera should run now."""
        with self._state.lock:
            waiting = self._state.drills.get((owner_id, camera_id))
        return waiting[0] if waiting else None

    def drill_result(self, owner_id: str | None, drill_id: str, result: DrillResult) -> Incident:
        """The detector's answer. If it found the test person, the alert goes out like a real one."""
        with self._state.lock:
            key = next((k for k, (d, _) in self._state.drills.items() if d == drill_id and k[0] == owner_id), None)
            waiting = self._state.drills.pop(key) if key else None
        if waiting is None:
            raise ApiError(404, "drill_not_found", "No drill is waiting for this result.")
        seen = f"Test person found in {result.seen} of {result.pictures} pictures"
        why = {"no_zones": "No restricted zone is set for this camera, so nobody entering can raise an alert.",
               "not_seen": f"The detector did not find the test person in the zone ({result.seen} of {result.pictures} pictures).",
               "not_entered": f"{seen}, but the zone rule did not count it as an entry.",
               "error": "The detector failed while testing."}.get(result.outcome)

        def change(i: Incident, now: datetime) -> dict | None:
            if i.resolved_at is not None or drill.state_of(i.checks, "detector") != "pending":
                return None
            fields: dict = {"zone_id": result.zone_id or ""}
            if result.snapshot:
                fields["evidence"] = [EvidenceRef(kind="snapshot", uri=evidence_uri(i.camera_id, drill_id), captured_at=now)]
            took = drill.ms_between(i.created_at, now)
            if why:
                return fields | drill.finished(drill.settle(i.checks, "detector", "failed", took, why), now)
            checks = drill.settle(i.checks, "detector", "passed", took, f"{seen}, {result.score:.0%} sure")
            return fields | {"checks": drill.settle(checks, "alert", "passed", 0), "detection_score": result.score,
                             "escalate_at": now + timedelta(seconds=self._after or 30)}

        incident = self._change(waiting[1], owner_id, change, "drill")
        if incident is None:
            raise ApiError(404, "drill_not_found", "This drill is already over.")
        if incident.resolved_at is None:
            self._state.run(self._announce_drill, incident)
        return incident

    def _announce_drill(self, incident: Incident) -> None:
        started = self._clock()
        self._announce(incident, everyone=False)

        def change(i: Incident, now: datetime) -> dict:
            sent = next((t for t in i.timeline if t.kind == "notified"), None)
            checks = drill.settle(i.checks, "alert", "passed", drill.ms_between(started, now))
            if drill.state_of(checks, "phone") == "pending" and (sent is None or not sent.devices):
                checks = drill.settle(checks, "phone", "failed", detail="No first responder has notifications on." if sent is None or not sent.failed
                                      else "The notification service refused every device.")
            return {"checks": checks}

        self._change(incident.id, incident.owner_id, change, "drill")

    # ------------------------------------------------------------ is anything still watching?
    def frame_seen(self, owner_id: str | None, session_id: str | None, camera_id: str, problem: str | None = None) -> None:
        """An analysed frame arrived. Called about once a second per camera, so it only touches memory, except for the
        first frame of a camera and the first one after a silence. `problem`: the worker says the picture shows nothing
        useful, so a frame that arrived is no sign that anything is being watched."""
        if owner_id is None or session_id is None or not self._stale:
            return
        key, now = (owner_id, camera_id), self._mono()
        with self._state.lock:
            if any(self._state.quiet.get(k, 0) > now for k in (key, (owner_id, session_id))):
                return
            watch = self._state.watches.get(key)
            fresh = watch is None or watch.session_id != session_id
            if problem is not None and not fresh:
                watch.last_seen, watch.last_seen_at, watch.problem = now, self._clock(), problem
                return  # tick() raises it, once
            restored = watch.stopped if watch else None
            self._state.watches[key] = Watch(owner_id, camera_id, session_id, now, self._clock(), problem=problem)
        if fresh:
            self._state.run(self._sessions.add_camera, session_id, camera_id)
        if fresh or restored:
            self._state.run(self._hub.publish, "monitoring", {"camera_id": camera_id, "state": "active"}, None, owner_id)
        if restored:
            self._state.run(self._restored, restored, owner_id)

    def _restored(self, incident_id: str, owner_id: str) -> None:
        """Frames are back. It stays in the list as something that happened, but nobody needs waking for it any more."""
        self._change(incident_id, owner_id, lambda i, now: {"escalate_at": None, "timeline": [*i.timeline, TimelineEntry(at=now, kind="monitoring_restored")]},
                     "monitoring_restored")

    def expect_silence(self, owner_id: str, session_id: str | None = None, camera_id: str | None = None) -> None:
        """Someone stopped the session or one camera on purpose, so its silence is not an alarm."""
        now = self._mono()
        with self._state.lock:
            self._state.quiet = {k: t for k, t in self._state.quiet.items() if t > now}
            for name in filter(None, (session_id, camera_id)):
                self._state.quiet[(owner_id, name)] = now + QUIET_SECONDS
            for key, watch in list(self._state.watches.items()):
                # A camera already reported as stopped goes too: the person has now dealt with it.
                if watch.owner_id == owner_id and (watch.session_id == session_id or watch.camera_id == camera_id or (watch.stopped and camera_id is None)):
                    del self._state.watches[key]
        self._hub.publish("monitoring", {"camera_id": camera_id, "state": "off"}, owner_id=owner_id)

    def session_ended(self, owner_id: str, session_id: str) -> None:
        """The worker says its session is over. If nobody asked for that (time limit, lost connection), cameras that
        were being watched no longer are: say so now rather than after the silence is noticed."""
        with self._state.lock:
            lost = [w for w in self._state.watches.values() if w.session_id == session_id and w.owner_id == owner_id and w.stopped is None]
        for watch in lost:
            self._stopped(watch, "The monitoring session ended.")

    def cameras(self, owner_id: str) -> list[dict]:
        """What is being watched now, by the API's own clock. Nothing listed means that nothing is."""
        now = self._mono()
        with self._state.lock:
            found = sorted((w for w in self._state.watches.values() if w.owner_id == owner_id), key=lambda w: w.camera_id)
        return [{"camera_id": w.camera_id, "state": "stopped" if w.stopped or w.problem or now - w.last_seen > self._stale else "active",
                 "problem": w.problem if now - w.last_seen <= self._stale else None,
                 "last_seen_at": w.last_seen_at, "incident_id": w.stopped} for w in found]

    def _stopped(self, watch: Watch, why: str) -> None:
        key = f"monitoring_stopped:{watch.session_id}:{watch.camera_id}:{watch.last_seen_at.isoformat()}"
        with self._state.lock:
            current = self._state.watches.get((watch.owner_id, watch.camera_id))
            if current is not watch or watch.stopped is not None:
                return  # frames came back, or it was already reported
            watch.stopped = incident_id_for(key, watch.owner_id)
        try:
            found = self._previews.newest(watch.owner_id, watch.camera_id)
            picture = (found[1].image, found[1].captured_at or found[1].received_at) if found else None
            incident, created = self._raise("monitoring_stopped", watch.owner_id, key, str(uuid.uuid5(uuid.NAMESPACE_URL, key)), watch.last_seen_at,
                                            watch.camera_id, picture, session_id=watch.session_id, message=why)
        except Exception:
            with self._state.lock:
                watch.stopped = None  # storage failed: try again at the next tick
            raise
        self._hub.publish("monitoring", {"camera_id": watch.camera_id, "state": "stopped"}, owner_id=watch.owner_id)
        with self._state.lock:
            back = self._state.watches.get((watch.owner_id, watch.camera_id)) is not watch
        if back:  # a frame arrived while this was being stored
            self._restored(incident.id, watch.owner_id)
        elif created:
            self._announce(incident, everyone=False)

    # ------------------------------------------------------------ the timer
    def tick(self) -> None:
        """Called every second. Never raises."""
        now, mono = self._clock(), self._mono()
        if self._state.next_restore is None or mono >= self._state.next_restore:
            try:
                self._restore(now)
                self._state.next_restore = mono + RESTORE_EVERY
            except Exception:
                log.exception("stored deadlines could not be read; trying again")
                self._state.next_restore = mono + RESTORE_RETRY
        with self._state.lock:
            overdue = [(i, owner) for i, (owner, at) in self._state.due.items() if at <= now]
            for incident_id, _ in overdue:
                del self._state.due[incident_id]  # put back by _track, or by _guard if storage fails
            silent = [w for w in self._state.watches.values() if w.stopped is None and (w.problem or mono - w.last_seen > self._stale)]
        for incident_id, owner_id in overdue:
            self._state.run(self._guard, incident_id, owner_id)
        for watch in silent:
            self._state.run(self._stopped_safely, watch)

    def _stopped_safely(self, watch: Watch) -> None:
        try:
            self._stopped(watch, drill.PICTURE_PROBLEMS.get(watch.problem or "", "No analysed picture is arriving."))
        except Exception:
            log.exception("monitoring stopped on %s could not be stored", watch.camera_id)

    def _guard(self, incident_id: str, owner_id: str) -> None:
        try:
            self._escalate(incident_id, owner_id)
        except Exception:
            log.exception("%s could not be escalated; trying again", incident_id)
            with self._state.lock:
                self._state.due.setdefault(incident_id, (owner_id, self._clock() + timedelta(seconds=5)))

    def _escalate(self, incident_id: str, owner_id: str) -> None:
        def change(i: Incident, now: datetime) -> dict | None:
            if i.status != "new" or i.escalate_at is None or i.escalate_at > now:
                return None  # answered in the meantime
            if i.event_type == "drill" and drill.state_of(i.checks, "detector") == "pending":
                return drill.finished(drill.settle(i.checks, "detector", "failed", detail="The detector did not answer the test."), now)
            level = i.escalation_level + 1
            if level > (1 if i.event_type == "drill" else len(REPEAT_AFTER) + 1):  # a drill escalates once, then it has its answer
                timeline = {"escalate_at": None, "timeline": [*i.timeline, TimelineEntry(at=now, kind="unanswered")]}
                if i.event_type != "drill":
                    return timeline
                checks = drill.settle(i.checks, "person", "failed", detail="Nobody answered.")
                if drill.state_of(checks, "phone") == "pending":
                    checks = drill.settle(checks, "phone", "failed", detail="No device reported showing the notification.")
                return timeline | drill.finished(checks, now)
            wait = (*REPEAT_AFTER, REPEAT_AFTER[-1])[level - 1] * max(self._after, 1)
            return {"escalation_level": level, "escalate_at": now + timedelta(seconds=wait), "timeline": [*i.timeline, TimelineEntry(at=now, kind="escalated")]}

        incident = self._change(incident_id, owner_id, change, "escalated")
        if incident is not None and incident.event_type == "drill" and incident.resolved_at is not None:
            with self._state.lock:
                self._state.drills = {k: v for k, v in self._state.drills.items() if v[1] != incident_id}
        if incident is not None and incident.escalate_at is not None:
            self._announce(incident, everyone=True)

    def _restore(self, now: datetime) -> None:
        stored = self._incidents.awaiting_answer()
        with self._state.lock:
            for i in stored:
                self._state.due.setdefault(i.id, (i.owner_id, i.escalate_at))
        if self._state.restored:
            return
        for s in self._sessions.running() if self._stale else ():
            with self._state.lock:
                for camera_id in s.cameras:
                    # Not `now`: the camera gets RESTORE_GRACE to send a frame to this new process.
                    self._state.watches.setdefault((s.owner_id, camera_id), Watch(s.owner_id, camera_id, s.session_id, self._mono() + RESTORE_GRACE - self._stale, now))
        self._state.restored = True

