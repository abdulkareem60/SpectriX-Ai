"""Live push to the dashboard: new and updated incidents the moment they are stored, and the worker's per-frame
detections (for drawing boxes over the live video).

Signed-in operators hold one Server-Sent Events stream (GET /v1/stream). Everything is in memory in one API
process, like the camera preview: with several API instances a shared broker (for example Redis pub/sub) would be
needed. Nothing here is stored; a client that was disconnected re-reads incidents with GET /v1/incidents.

Publishing is thread-safe and never blocks: routes run in FastAPI's thread pool, while each subscriber's queue
belongs to the event loop that serves its stream. A slow client loses its oldest queued messages instead of
holding memory or slowing the worker.
"""

import asyncio
import json
import threading
from datetime import UTC, datetime
from typing import Any

from ..errors import ApiError

MAX_SUBSCRIBERS = 64
QUEUE_SIZE = 256


class Subscription:
    def __init__(self, sub_id: int, loop: asyncio.AbstractEventLoop, cameras: frozenset[str], owner_id: str, browser_id: str | None = None) -> None:
        self.id = sub_id
        self.browser_id = browser_id
        self.closed = False
        self.loop = loop
        self.owner_id = owner_id  # the browser owner: it receives only that owner's incidents and detections
        self.cameras = cameras  # that owner's cameras whose detections this client wants
        self.queue: asyncio.Queue[tuple[str, str]] = asyncio.Queue(QUEUE_SIZE)
        self.dropped = 0


class LiveHub:
    def __init__(self, max_subscribers: int = MAX_SUBSCRIBERS) -> None:
        self._lock = threading.Lock()
        self._subs: dict[int, Subscription] = {}
        self._next_id = 0
        self._max = max_subscribers

    @property
    def subscriber_count(self) -> int:
        with self._lock:
            return len(self._subs)

    def subscribe(self, cameras: frozenset[str], owner_id: str, browser_id: str | None = None) -> Subscription:
        """Call from the event loop that will read the queue."""
        loop = asyncio.get_running_loop()
        with self._lock:
            if len(self._subs) >= self._max:
                raise ApiError(429, "too_many_streams", f"At most {self._max} live streams can be open at once.")
            self._next_id += 1
            sub = Subscription(self._next_id, loop, cameras, owner_id, browser_id)
            self._subs[sub.id] = sub
        return sub

    def unsubscribe(self, sub: Subscription) -> None:
        with self._lock:
            self._subs.pop(sub.id, None)

    def disconnect(self, browser_id: str) -> None:
        """End a removed device's open streams now instead of when they next reconnect."""
        with self._lock:
            targets = [s for s in self._subs.values() if s.browser_id == browser_id]
        for sub in targets:
            sub.closed = True
            self.unsubscribe(sub)
            try:
                sub.loop.call_soon_threadsafe(_offer, sub, ("closed", "{}"))
            except RuntimeError:
                pass

    def publish(self, kind: str, data: dict[str, Any], camera_id: str | None = None, owner_id: str | None = None) -> int:
        """Send one message to `owner_id`'s interested subscribers; returns how many were offered it. A message without
        an owner (the laptop worker) goes to no one. Safe from any thread."""
        if owner_id is None:
            return 0
        body = json.dumps({**data, "server_time": datetime.now(UTC).isoformat(timespec="milliseconds")},
                          separators=(",", ":"), default=str)
        with self._lock:
            targets = [s for s in self._subs.values() if s.owner_id == owner_id
                       and (kind != "detections" or (camera_id is not None and camera_id in s.cameras))]
        for sub in targets:
            try:
                sub.loop.call_soon_threadsafe(_offer, sub, (kind, body))
            except RuntimeError:  # that loop has closed; the stream is going away
                self.unsubscribe(sub)
        return len(targets)


def _offer(sub: Subscription, message: tuple[str, str]) -> None:
    if sub.queue.full():
        sub.queue.get_nowait()  # drop the oldest message rather than block or grow
        sub.dropped += 1
    sub.queue.put_nowait(message)


def sse(kind: str, data: str) -> str:
    return f"event: {kind}\ndata: {data}\n\n"
