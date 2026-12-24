"""Monitoring sessions and their ingest tokens.

A browser starts monitoring through the API, which records a session with that browser's owner and creates an
ingest token for the GPU worker. The worker sends events, snapshots, previews and detections with the token in its
usual `X-Worker-Key` header; the API looks up the session and stores everything as that owner's. The owner never
comes from the worker's message. A token works until its session ends (plus a short grace for snapshots still
uploading) or expires.
"""

import hashlib
import secrets
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from ..repositories.base import MonitoringSession

TOKEN_PREFIX = "ses_"
CACHE_SECONDS = 30.0  # the worker sends several requests a second; do not read Firestore for each one
SESSION_MAX = timedelta(minutes=70)  # the runner stops every session within 60 minutes


def token_hash(secret: str) -> str:
    return hashlib.sha256(("spectrix-ingest:" + secret).encode()).hexdigest()


def room_for(owner_id: str) -> str:
    """The LiveKit room of one browser owner. Only that owner's browser gets passes for it."""
    return "spx-" + hashlib.sha256(owner_id.encode()).hexdigest()[:24]


class SessionRegistry:
    def __init__(self, repo, grace_seconds: int = 60, clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self._repo, self._grace, self._clock = repo, timedelta(seconds=grace_seconds), clock
        self._cache: dict[str, tuple[float, MonitoringSession | None]] = {}
        self._lock = threading.Lock()

    def create(self, owner_id: str) -> tuple[MonitoringSession, str]:
        """A new session for owner_id and its ingest token (returned once; only its hash is stored)."""
        session_id = secrets.token_hex(12)
        secret = secrets.token_urlsafe(32)
        now = self._clock()
        session = MonitoringSession(session_id, owner_id, token_hash(secret), now, now + SESSION_MAX)
        self._repo.create(session)
        return session, f"{TOKEN_PREFIX}{session_id}.{secret}"

    def _load(self, session_id: str) -> MonitoringSession | None:
        now = time.monotonic()
        with self._lock:
            hit = self._cache.get(session_id)
        if hit and now - hit[0] < CACHE_SECONDS:
            return hit[1]
        session = self._repo.get(session_id)
        with self._lock:
            if len(self._cache) > 1000:
                self._cache.clear()
            self._cache[session_id] = (now, session)
        return session

    def resolve(self, token: str) -> MonitoringSession | None:
        """The live session this ingest token belongs to, or None (unknown, wrong secret, ended or expired)."""
        if not token.startswith(TOKEN_PREFIX):
            return None
        session_id, dot, secret = token[len(TOKEN_PREFIX):].partition(".")
        if not dot or not secret or len(session_id) != 24:
            return None
        session = self._load(session_id)
        if session is None or not secrets.compare_digest(session.token_hash, token_hash(secret)):
            return None
        now = self._clock()
        if now > session.expires_at or (session.ended_at is not None and now > session.ended_at + self._grace):
            return None
        return session

    def end(self, session_id: str) -> None:
        self._repo.end(session_id, self._clock())
        with self._lock:
            self._cache.pop(session_id, None)

    def add_camera(self, session_id: str, camera_id: str) -> None:
        self._repo.add_camera(session_id, camera_id)

    def running(self) -> list[MonitoringSession]:
        return self._repo.running(self._clock())

    def get(self, session_id: str) -> MonitoringSession | None:
        return self._repo.get(session_id)
