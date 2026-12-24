"""Registered People, camera side: reads a printed QR card at the check-in spot and follows that ONE person to the zone.

A card is tied to a track only when exactly one person stands at the spot and the code is on that person. The tie ends
at the first doubt: the track is lost or jumps, somebody else comes too close to tell them apart, the same card shows up
on a second person, or too much time passes. An entry without an unbroken tie is reported as not linked, and the
dashboard shows "Not confirmed". So someone who follows the cardholder in is never given the cardholder's status.

This runs after the entry's event has been handed to the publisher and can never stop, delay or change an alert. The
worker never learns whose card it is: it sends the code to the API, which answers nothing.
"""

import logging
import queue
import re
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import httpx
import numpy as np

from .detection import TrackedPerson
from .events import utc_rfc3339
from .rules import ZoneEntry
from .zones import anchor_point, point_in_polygon

log = logging.getLogger("nigah_worker.checkin")

CARD = re.compile(r"^SPX1:([A-Z2-7]{26})$")
READ_EVERY = timedelta(seconds=0.25)  # looking for a code takes 10-50 ms, so not on every frame
READ_AGAIN_EVERY = timedelta(seconds=1)  # once a card is read: only to notice a second one
ENTER_WITHIN = timedelta(seconds=30)
LOST_AFTER = timedelta(seconds=0.5)
OVERLAP = 0.35  # shared area as a part of the smaller box: closer than this, the tracker can swap two people
Box = tuple[float, float, float, float]


@dataclass(frozen=True)
class CardSeen:
    token: str
    x: float  # centre of the code, in pixels of the frame
    y: float


def read_cards(image: np.ndarray, box: Box) -> list[CardSeen]:
    """The SpectriX codes inside `box` (with a margin) of the frame."""
    import cv2

    h, w = image.shape[:2]
    mx, my = 0.15 * (box[2] - box[0]), 0.1 * (box[3] - box[1])
    x1, y1, x2, y2 = max(0, int(box[0] - mx)), max(0, int(box[1] - my)), min(w, int(box[2] + mx)), min(h, int(box[3] + my))
    if x2 - x1 < 20 or y2 - y1 < 20:
        return []
    crop = cv2.cvtColor(image[y1:y2, x1:x2], cv2.COLOR_BGR2GRAY)
    detector = cv2.QRCodeDetectorAruco()  # reads as many codes as QRCodeDetector and is faster
    for scale in (1, 2) if max(crop.shape) <= 960 else (1,):  # a small code is often readable only when enlarged
        picture = crop if scale == 1 else cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        try:
            ok, texts, corners, _ = detector.detectAndDecodeMulti(picture)
        except cv2.error:
            continue
        found = []
        for text, quad in zip(texts, corners, strict=False) if ok and corners is not None else ():
            m = CARD.match(text or "")
            if m:
                cx, cy = np.asarray(quad, dtype=float).reshape(-1, 2).mean(axis=0) / scale
                found.append(CardSeen(m.group(1), x1 + float(cx), y1 + float(cy)))
        if found:
            return found
    return []


@dataclass
class _Tie:
    checkin_id: str
    token: str
    read_at: datetime
    box: Box
    seen: datetime
    entered: bool = False
    ended: str | None = None  # why it no longer counts


def _overlap(a: Box, b: Box) -> float:
    w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0.0
    return w * h / max(1.0, min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1])))


def _inside(x: float, y: float, b: Box) -> bool:
    return b[0] <= x <= b[2] and b[1] <= y <= b[3]


class CheckinLinker:
    """Pure logic: frames in, reports out through `send(path, body)`. `read` finds the codes in one person's box."""

    def __init__(self, send: Callable[[str, dict[str, Any]], None], anchor: str = "bottom_center",
                 read: Callable[[np.ndarray, Box], list[CardSeen]] = read_cards) -> None:
        self._send, self._anchor, self._read = send, anchor, read
        self.zone_id: str | None = None
        self.spot: tuple[tuple[float, float], ...] = ()
        self._session = ""
        self._ties: dict[int, _Tie] = {}
        self._next_read: datetime | None = None
        self.last_read: datetime | None = None

    def configure(self, zone_id: str | None, spot: tuple[tuple[float, float], ...]) -> None:
        """The check-in spot saved in the dashboard; no zone means the pilot is off on this camera."""
        if (zone_id, spot) != (self.zone_id, self.spot):
            self.zone_id, self.spot = zone_id, spot
            self._ties.clear()

    def observe(self, image: np.ndarray, people: list[TrackedPerson], now: datetime, width: int, height: int, session: str,
                entries: list[tuple[ZoneEntry, dict[str, Any]]]) -> None:
        if session != self._session:  # track numbers started again
            self._session = session
            self._ties.clear()
        if self.zone_id is None:
            return
        self._follow(people, now)
        for entry, event in entries:
            if entry.zone_id == self.zone_id:
                self._report(entry, event)
        self._look_for_card(image, people, now, width, height)

    # -- following the person who checked in ---------------------------------------------------------------
    def _follow(self, people: list[TrackedPerson], now: datetime) -> None:
        here = {p.track_id: p for p in people}
        for track, tie in list(self._ties.items()):
            person = here.get(track)
            if person is None:
                if now - tie.seen > LOST_AFTER:
                    tie.ended = tie.ended or "track_lost"
                if now - tie.seen > ENTER_WITHIN:
                    del self._ties[track]
                continue
            if tie.ended is None:
                if now - tie.seen > LOST_AFTER or (now - tie.seen <= timedelta(seconds=0.2) and _overlap(tie.box, person.box) <= 0.1):
                    tie.ended = "track_lost"  # away too long, or somewhere else at once: this may be another person
                elif any(p.track_id != track and _overlap(p.box, person.box) >= OVERLAP for p in people):
                    tie.ended = "people_too_close"
                elif not tie.entered and now - tie.read_at > ENTER_WITHIN:
                    tie.ended = "check_in_expired"
            tie.box, tie.seen = person.box, now

    def _report(self, entry: ZoneEntry, event: dict[str, Any]) -> None:
        tie = self._ties.get(entry.track_id)
        reason = "no_check_in" if tie is None else tie.ended or "linked"
        if tie is not None:
            tie.entered = True
        self._send("entries", {
            "event_id": event["event_id"], "idempotency_key": event["idempotency_key"], "zone_id": entry.zone_id, "session": self._session,
            "track_id": entry.track_id, "occurred_at": event["occurred_at"], "reason": reason,
            "checkin_id": tie.checkin_id if tie is not None and reason == "linked" else None})

    # -- reading a card -----------------------------------------------------------------------------------
    def _look_for_card(self, image: np.ndarray, people: list[TrackedPerson], now: datetime, width: int, height: int) -> None:
        at_spot = [p for p in people if point_in_polygon(anchor_point(p.box, width, height, self._anchor), self.spot)]
        if len(at_spot) != 1 or (self._next_read is not None and now < self._next_read):
            return
        person = at_spot[0]
        others = [p for p in people if p.track_id != person.track_id]
        if any(_overlap(p.box, person.box) >= OVERLAP for p in others):
            return
        old = self._ties.get(person.track_id)
        if old is not None and old.ended == "card_seen_twice":
            return
        self._next_read = now + (READ_EVERY if old is None or old.ended else READ_AGAIN_EVERY)
        cards = [c for c in self._read(image, person.box) if not any(_inside(c.x, c.y, p.box) for p in others)]
        if len({c.token for c in cards}) != 1:
            return
        token = cards[0].token
        self.last_read = now
        twice = [t for track, t in self._ties.items() if track != person.track_id and t.token == token and now - t.seen <= LOST_AFTER]
        if twice or (old is not None and old.ended is None and old.token != token):
            # One card on two people, or two cards on one: nobody can say who is who.
            for tie in twice:
                tie.ended = "card_seen_twice"
            self._ties[person.track_id] = _Tie("", token, now, person.box, now, ended="card_seen_twice")
            return
        if old is not None and old.ended is None:
            return  # still the same check-in
        tie = self._ties[person.track_id] = _Tie(uuid.uuid4().hex, token, now, person.box, now)
        log.info("Card read at the check-in spot, track %s", person.track_id)
        self._send("check-ins", {"checkin_id": tie.checkin_id, "session": self._session, "track_id": person.track_id,
                                 "read_at": utc_rfc3339(now), "token": token})


class CheckinService:
    """The linker plus its connection to the API: reads the check-in spot now and then, and sends reports in order on
    its own thread, so a slow API never holds up detection. Reports are kept in memory only (a card's code is a secret)."""

    RETRY_DELAYS = (1.0, 2.0, 4.0, 8.0, 15.0, 30.0)

    def __init__(self, base_url: str, worker_key: str, camera_id: str, anchor: str, poll_seconds: float = 60.0, timeout: float = 70.0,
                 transport: httpx.BaseTransport | None = None, sleep: Callable[[float], object] | None = None) -> None:
        self._client = httpx.Client(base_url=base_url.rstrip("/"), timeout=timeout, transport=transport,
                                    headers={"X-Worker-Key": worker_key, "User-Agent": "nigahsense-worker/0.1"})
        self._path = f"/v1/worker/cameras/{camera_id}"
        self._poll = poll_seconds
        self._queue: queue.Queue[tuple[str, dict[str, Any]] | None] = queue.Queue(maxsize=200)
        self._stop = threading.Event()
        self._sleep = sleep or self._stop.wait
        self._point: tuple[str | None, tuple[tuple[float, float], ...]] = (None, ())
        self.linker = CheckinLinker(self._enqueue, anchor)
        self.sent = self.failed = 0
        self._threads: list[threading.Thread] = []

    def observe(self, *args, **kwargs) -> None:
        self.linker.configure(*self._point)
        self.linker.observe(*args, **kwargs)

    def _enqueue(self, path: str, body: dict[str, Any]) -> None:
        try:
            self._queue.put_nowait((path, body))
        except queue.Full:
            self.failed += 1  # that entry shows "Not confirmed"

    def refresh_point(self) -> None:
        try:
            r = self._client.get(f"{self._path}/check-in")
            if r.status_code == 404:  # an API without Registered People
                self._point = (None, ())
            elif r.status_code == 200:
                d = r.json()
                self._point = (d["zone_id"], tuple((float(p["x"]), float(p["y"])) for p in d["spot"])) if d.get("enabled") else (None, ())
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as e:
            log.warning("Check-in spot not refreshed (%s); keeping the current one", type(e).__name__)

    def send_one(self, path: str, body: dict[str, Any]) -> bool:
        error = ""
        for delay in (0.0, *self.RETRY_DELAYS):
            if delay:
                if self._stop.is_set():
                    break
                self._sleep(delay)
            try:
                r = self._client.post(f"{self._path}/{path}", json=body)
                if r.status_code == 204:
                    self.sent += 1
                    return True
                error = f"HTTP {r.status_code}"
                if r.status_code < 500 and r.status_code not in (408, 429):
                    break
            except httpx.HTTPError as e:
                error = type(e).__name__
        self.failed += 1
        log.warning("Identity report (%s) not sent: %s. The alert itself was sent.", path, error)
        return False

    def start(self) -> None:
        self._threads = [threading.Thread(target=self._send_loop, name="checkin-sender", daemon=True),
                         threading.Thread(target=self._poll_loop, name="checkin-spot", daemon=True)]
        for t in self._threads:
            t.start()

    def _send_loop(self) -> None:
        while (item := self._queue.get()) is not None:
            self.send_one(*item)

    def _poll_loop(self) -> None:
        self.refresh_point()
        while not self._stop.wait(self._poll):
            self.refresh_point()

    def status(self) -> dict[str, Any]:
        read = self.linker.last_read
        return {"on": self._point[0] is not None, "last_read": round(read.timestamp() * 1000) if read else None}

    def close(self, timeout: float = 10.0) -> None:
        self._stop.set()
        try:
            self._queue.put_nowait(None)
        except queue.Full:
            pass
        deadline = time.monotonic() + timeout
        for t in self._threads:
            t.join(max(0.0, deadline - time.monotonic()))
        self._client.close()
