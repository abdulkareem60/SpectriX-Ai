"""Browser keys: which browser profile a request comes from, so monitoring data stays private to that profile.

The whole team signs in with one shared login, so the Firebase UID cannot tell people apart. Each browser profile
therefore holds its own ECDSA P-256 key pair, created by the website with WebCrypto as NON-extractable (the private
key cannot be read or copied out of that profile, see RFC 9449 section 2). The public key is registered here once.
Every later request carries a short proof in `X-Browser-Proof`: a compact JWS (ES256) over the request's method and
path, a time and a random ID. A proof is accepted for one request only, within PROOF_MAX_AGE_SECONDS.

Data belongs to an OWNER (a random ID), not directly to a key: a browser key points at its owner. Normally that is
one key per owner. The one-time recovery code moves an owner to a new key (a new browser), and the old key stops
working, without rewriting any incident or snapshot.

A DEVICE LINK lets the owner use a second device (for example the phone that sends a camera, next to the laptop that
watches it) with the SAME monitoring data. A device that already belongs to the owner asks for a link code: one-time,
valid LINK_TTL_SECONDS, shown only on that device. Entered on the new device, it adds that device's NEW key to the
owner, and no other key is stopped. Without the code, another browser on the same login gets nothing. Each linked
device can be stopped on its own ("forget this browser"); a later recovery still stops every key of the owner.

This is privacy BETWEEN BROWSERS on top of the shared login, not proof of who a person is.
"""

import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import jwt
from jwt.algorithms import ECAlgorithm

from .errors import ApiError

PROOF_HEADER = "X-Browser-Proof"
PROOF_TYPE = "spx-proof"
PROOF_MAX_AGE_SECONDS = 60
CACHE_SECONDS = 60.0  # how long a browser record is reused before it is read again (Firestore reads cost quota)
BROWSER_ID_LEN = 43  # base64url SHA-256 thumbprint
LINK_TTL_SECONDS = 600  # a device link code works once, for 10 minutes
LINKS_PER_OWNER_PER_DAY = 20


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def thumbprint(jwk: dict[str, Any]) -> str:
    """RFC 7638 JWK thumbprint (SHA-256) of an EC public key: the browser's ID."""
    canonical = json.dumps({"crv": jwk["crv"], "kty": jwk["kty"], "x": jwk["x"], "y": jwk["y"]}, separators=(",", ":"), sort_keys=True)
    return b64url(hashlib.sha256(canonical.encode()).digest())


def public_jwk(raw: Any) -> dict[str, str]:
    """Only a P-256 public key with exactly the fields we need (never a private key)."""
    if not isinstance(raw, dict) or raw.get("kty") != "EC" or raw.get("crv") != "P-256" or "d" in raw:
        raise ValueError("not a P-256 public key")
    x, y = raw.get("x"), raw.get("y")
    if not (isinstance(x, str) and isinstance(y, str) and len(x) == 43 and len(y) == 43):
        raise ValueError("bad coordinates")
    key = {"kty": "EC", "crv": "P-256", "x": x, "y": y}
    ECAlgorithm.from_jwk(json.dumps(key))  # raises if the point is not on the curve
    return key


def new_recovery_code() -> str:
    """About 100 random bits, as five groups of four from an unambiguous alphabet: XXXX-XXXX-XXXX-XXXX-XXXX."""
    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    raw = "".join(secrets.choice(alphabet) for _ in range(20))
    return "-".join(raw[i : i + 4] for i in range(0, 20, 4))


def new_link_code() -> str:
    """About 50 random bits, as two groups of five from the same alphabet: XXXXX-XXXXX. Short-lived and one-time."""
    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    raw = "".join(secrets.choice(alphabet) for _ in range(10))
    return raw[:5] + "-" + raw[5:]


def link_hash(code: str) -> str:
    normal = "".join(ch for ch in code.upper() if ch.isalnum())
    return hashlib.sha256(("spectrix-link:" + normal).encode()).hexdigest()


def recovery_hash(code: str) -> str:
    normal = "".join(ch for ch in code.upper() if ch.isalnum())
    return hashlib.sha256(("spectrix-recovery:" + normal).encode()).hexdigest()


@dataclass(frozen=True)
class BrowserRecord:
    browser_id: str
    owner_id: str
    public_key: dict[str, str]
    created_at: datetime
    revoked_at: datetime | None = None
    label: str = ""


@dataclass(frozen=True)
class BrowserPrincipal:
    """The caller's browser and the owner whose monitoring data it may see."""

    browser_id: str
    owner_id: str


class ReplayGuard:
    """Proof IDs seen in the last PROOF_MAX_AGE_SECONDS (twice that, to cover clock skew). One API process, as with
    the preview store; with several processes a shared store would be needed."""

    def __init__(self, ttl: float = 2 * PROOF_MAX_AGE_SECONDS, max_items: int = 200_000) -> None:
        self._ttl, self._max = ttl, max_items
        self._seen: OrderedDict[str, float] = OrderedDict()
        self._lock = threading.Lock()

    def first_use(self, key: str, now: float | None = None) -> bool:
        now = time.monotonic() if now is None else now
        with self._lock:
            while self._seen and (next(iter(self._seen.values())) < now - self._ttl or len(self._seen) > self._max):
                self._seen.popitem(last=False)
            if key in self._seen:
                return False
            self._seen[key] = now
            return True


def signed_path(request: Any) -> str:
    """The path exactly as the browser sent it (percent-encoded, without the query), which is what it signs."""
    raw = request.scope.get("raw_path")
    return raw.decode("latin-1").split("?", 1)[0] if raw else request.url.path


def _deny(code: str, message: str) -> ApiError:
    return ApiError(401, code, message)


def verify_proof(proof: str | None, method: str, path: str, key_for: Callable[[dict[str, Any]], dict[str, str]],
                 guard: ReplayGuard, now: float | None = None) -> tuple[dict[str, Any], dict[str, Any]]:
    """Check a proof for this exact request. `key_for(header)` returns the public JWK to verify with (raising ApiError
    if the browser is unknown). Returns (header, payload)."""
    if not proof:
        raise _deny("browser_proof_required", "This browser is not recognised. Reload the page to set it up.")
    try:
        header = jwt.get_unverified_header(proof)
    except jwt.PyJWTError:
        raise _deny("invalid_browser_proof", "The browser proof is not valid.") from None
    if header.get("alg") != "ES256" or header.get("typ") != PROOF_TYPE:
        raise _deny("invalid_browser_proof", "The browser proof is not valid.")
    key = key_for(header)
    try:
        payload = jwt.decode(proof, ECAlgorithm.from_jwk(json.dumps(key)), algorithms=["ES256"],
                             options={"require": [], "verify_exp": False, "verify_iat": False, "verify_nbf": False, "verify_aud": False})
    except jwt.PyJWTError:
        raise _deny("invalid_browser_proof", "The browser proof is not valid.") from None
    now = time.time() if now is None else now
    t, jti = payload.get("t"), payload.get("j")
    if payload.get("m") != method.upper() or payload.get("p") != path:
        raise _deny("invalid_browser_proof", "The browser proof was made for a different request.")
    if not isinstance(t, (int, float)) or abs(now - t) > PROOF_MAX_AGE_SECONDS:
        # The server's time lets a browser whose clock is wrong correct its next proofs.
        raise ApiError(401, "browser_proof_expired", "The browser proof has expired. Check this computer's clock and try again.",
                       details={"server_time": int(now)})
    if not isinstance(jti, str) or not 16 <= len(jti) <= 64 or not guard.first_use(f"{thumbprint(key)}:{jti}"):
        raise _deny("browser_proof_reused", "The browser proof was already used.")
    return header, payload


class BrowserRegistry:
    """Registration, lookup (cached), forgetting and recovery of browser keys."""

    def __init__(self, repo, clock: Callable[[], datetime] = lambda: datetime.now(UTC), per_day: int = 50) -> None:
        self._repo, self._clock, self._per_day = repo, clock, per_day
        self._cache: dict[str, tuple[float, BrowserRecord | None]] = {}
        self._lock = threading.Lock()
        self._day, self._registered_today = "", 0
        self._links_today: dict[str, int] = {}

    def get(self, browser_id: str) -> BrowserRecord | None:
        now = time.monotonic()
        with self._lock:
            hit = self._cache.get(browser_id)
        if hit and now - hit[0] < CACHE_SECONDS:
            return hit[1]
        record = self._repo.get(browser_id)
        with self._lock:
            if len(self._cache) > 10_000:
                self._cache.clear()
            self._cache[browser_id] = (now, record)
        return record

    def _forget_cached(self, browser_id: str) -> None:
        with self._lock:
            self._cache.pop(browser_id, None)

    def active(self, browser_id: str) -> BrowserRecord:
        record = self.get(browser_id) if len(browser_id) == BROWSER_ID_LEN else None
        if record is None or record.revoked_at is not None:
            raise _deny("browser_not_registered", "This browser is not set up, or it was forgotten. Reload the page.")
        return record

    def _count_registration(self) -> None:
        day = self._clock().strftime("%Y-%m-%d")
        with self._lock:
            if day != self._day:
                self._day, self._registered_today = day, 0
            if self._registered_today >= self._per_day:
                raise ApiError(429, "too_many_browsers", "Too many new browsers were set up today. Try again tomorrow.")
            self._registered_today += 1

    def register(self, key: dict[str, str], label: str) -> tuple[BrowserRecord, str | None]:
        """A new key gets a new owner and a recovery code (shown once). Registering the same key again is harmless
        and returns no code."""
        browser_id = thumbprint(key)
        existing = self._repo.get(browser_id)
        if existing is not None:
            if existing.revoked_at is not None:
                raise _deny("browser_forgotten", "This browser was forgotten. Clear this site's data to set it up again.")
            return existing, None
        self._count_registration()
        code = new_recovery_code()
        record = BrowserRecord(browser_id, "own_" + secrets.token_urlsafe(18), key, self._clock(), None, label[:80])
        self._repo.create(record, recovery_hash(code))
        self._forget_cached(browser_id)
        return record, code

    def forget(self, browser_id: str) -> None:
        self._repo.revoke(browser_id, self._clock())
        self._forget_cached(browser_id)

    def recover(self, key: dict[str, str], code: str, label: str) -> tuple[BrowserRecord, str]:
        """Move the owner of `code` to this new key: earlier keys of that owner stop working, and a new code replaces
        the used one."""
        owner_id = self._repo.owner_for_recovery(recovery_hash(code))
        if owner_id is None:
            raise ApiError(400, "invalid_recovery_code", "That recovery code is not valid.")
        browser_id = thumbprint(key)
        existing = self._repo.get(browser_id)
        if existing is not None and existing.owner_id != owner_id and existing.revoked_at is None:
            # This browser already has data of its own; recovering here would hide it.
            raise ApiError(409, "browser_has_data", "This browser already has its own monitoring data. Use a new browser profile to recover.")
        new_code = new_recovery_code()
        record = BrowserRecord(browser_id, owner_id, key, self._clock(), None, label[:80])
        revoked = self._repo.move_owner(record, recovery_hash(code), recovery_hash(new_code), self._clock())
        for old in [*revoked, browser_id]:
            self._forget_cached(old)
        return record, new_code


    def create_link(self, owner_id: str, issued_by: str) -> tuple[str, datetime]:
        """A one-time code that adds ANOTHER device to this owner (see the module docstring). Only its hash is kept."""
        now = self._clock()
        with self._lock:
            day = now.strftime("%Y-%m-%d")
            if day != self._day:
                self._day, self._registered_today, self._links_today = day, 0, {}
            if self._links_today.get(owner_id, 0) >= LINKS_PER_OWNER_PER_DAY:
                raise ApiError(429, "too_many_links", "Too many device codes today. Try again tomorrow.")
            self._links_today[owner_id] = self._links_today.get(owner_id, 0) + 1
        code = new_link_code()
        expires_at = datetime.fromtimestamp(now.timestamp() + LINK_TTL_SECONDS, UTC)
        self._repo.create_link(link_hash(code), owner_id, issued_by, expires_at)
        return code, expires_at

    def link(self, key: dict[str, str], code: str, label: str) -> BrowserRecord:
        """Add this NEW key to the owner of a valid link code, and use the code up. Earlier keys keep working."""
        browser_id = thumbprint(key)
        if self._repo.get(browser_id) is not None:
            # The website always links a freshly made key; an existing one keeps its own data and owner.
            raise ApiError(409, "browser_already_set_up", "This key is already set up. Reload the page and try again.")
        now = self._clock()
        try:
            record = self._repo.use_link(link_hash(code), now,
                                         lambda owner_id: BrowserRecord(browser_id, owner_id, key, now, None, label[:80]))
        except KeyError:
            raise ApiError(400, "invalid_link_code", "That device code is not valid or has expired. Make a new one.") from None
        self._forget_cached(browser_id)
        return record


def constant_time_equal(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())
