"""Phone and laptop notifications for new incidents (Web Push, RFC 8030; payloads are encrypted for one browser).

One notification per incident, sent after the incident is stored and after the worker got its answer, so a slow push
service never delays an alert. Off unless VAPID_PRIVATE_KEY is set.
"""

import base64
import hashlib
import json
import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Literal, NamedTuple

from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

from ..errors import ApiError
from ..repositories.base import PushRepository
from ..schemas.incidents import Incident
from ..schemas.push import PushSubscribe, StoredSubscription

log = logging.getLogger(__name__)

TTL_SECONDS = 60 * 60  # how long the push service keeps trying to reach a phone that is off
TIMEOUT_SECONDS = 10
# The dashboard renews its subscription when it is opened. A device nobody opens the dashboard on for this long stops
# getting alerts, so a lost phone or a former colleague's laptop does not receive them for ever.
MAX_AGE = timedelta(days=30)

Outcome = Literal["sent", "gone", "failed"]
Send = Callable[[StoredSubscription, dict], Outcome]


class Delivery(NamedTuple):
    """`sent`: accepted by the push services. It does not mean that the phone showed it or that anyone looked."""

    sent: int
    failed: int


def subscription_id(endpoint: str) -> str:
    return hashlib.sha256(endpoint.encode("utf-8")).hexdigest()


class WebPushSender:
    def __init__(self, private_key: str, subject: str) -> None:
        self._vapid = Vapid.from_string(private_key)
        self._subject = subject
        point = self._vapid.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        self.public_key = base64.urlsafe_b64encode(point).decode().rstrip("=")

    def __call__(self, sub: StoredSubscription, message: dict) -> Outcome:
        try:
            webpush(
                {"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}},
                data=json.dumps(message, separators=(",", ":")),
                vapid_private_key=self._vapid,
                vapid_claims={"sub": self._subject},
                ttl=TTL_SECONDS,
                headers={"Urgency": "high"},  # wake a phone that is saving battery
                timeout=TIMEOUT_SECONDS,
            )
            return "sent"
        except WebPushException as e:
            status = e.response.status_code if e.response is not None else None
            if status in (404, 410):  # the browser unsubscribed, or the site's permission was removed
                return "gone"
            log.warning("push service answered %s", status)
        except Exception as e:  # noqa: BLE001 - a notification must never break anything else
            log.warning("push could not be sent: %s", type(e).__name__)  # not the message: it can contain the endpoint
        return "failed"


class PushService:
    def __init__(self, repo: PushRepository, send: Send | None, public_key: str | None,
                 clock: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self._repo, self._send, self.public_key, self._clock = repo, send, public_key, clock

    def _sender(self) -> Send:
        if self._send is None:
            raise ApiError(503, "push_disabled", "Notifications are not set up on this server.")
        return self._send

    def subscribe(self, sub: PushSubscribe, uid: str, owner_id: str, browser_id: str | None = None) -> None:
        """Notifications for `owner_id`'s incidents only (the browser that subscribes)."""
        self._sender()
        self._repo.save(subscription_id(sub.endpoint), StoredSubscription(
            endpoint=sub.endpoint, p256dh=sub.keys.p256dh, auth=sub.keys.auth, uid=uid, saved_at=self._clock(), owner_id=owner_id, browser_id=browser_id))

    def unsubscribe(self, endpoint: str) -> None:
        """The endpoint is a long random address only that browser knows, so holding it is enough to remove it."""
        self._repo.delete(subscription_id(endpoint))

    def send_test(self, endpoint: str, uid: str, owner_id: str) -> None:
        send, key = self._sender(), subscription_id(endpoint)
        sub = self._repo.get(key)
        if sub is None or sub.uid != uid or sub.owner_id != owner_id:
            raise ApiError(404, "push_not_subscribed", "This device is not subscribed to notifications.")
        outcome = send(sub, {"kind": "test"})
        if outcome == "gone":
            self._repo.delete(key)
            raise ApiError(404, "push_not_subscribed", "This device is not subscribed to notifications.")
        if outcome == "failed":
            raise ApiError(502, "push_failed", "The notification service did not accept the message.")

    def subscribed(self, owner_id: str) -> set[str]:
        """The owner's devices that would be notified now."""
        oldest = self._clock() - MAX_AGE
        return {s.browser_id for _, s in self._repo.list() if s.owner_id == owner_id and s.browser_id and s.saved_at >= oldest}

    def remove_device(self, browser_id: str) -> None:
        for key, sub in self._repo.list():
            if sub.browser_id == browser_id:
                self._repo.delete(key)

    def notify_incident(self, incident: Incident, wanted: Callable[[StoredSubscription], bool] = lambda _: True,
                        receipt: Callable[[StoredSubscription], str] | None = None, **extra: object) -> Delivery | None:
        """Tell the incident owner's subscribed devices (those that are `wanted`) about an incident. Runs in the
        background and never raises. None: notifications are off, or the incident has no owner (the laptop worker), so
        no browser could open it. `receipt` makes the token a device sends back once it has shown the message."""
        if self._send is None or incident.owner_id is None:
            return None
        send = self._send
        try:
            message = {"kind": "incident", "id": incident.id, "event_type": incident.event_type, "camera_id": incident.camera_id,
                       "zone_id": incident.zone_id, "occurred_at": incident.occurred_at.isoformat(), **extra}
            oldest = self._clock() - MAX_AGE

            def one(item: tuple[str, StoredSubscription]) -> Outcome:
                key, sub = item
                outcome = "gone" if sub.saved_at < oldest else send(sub, message if receipt is None else {**message, "receipt": receipt(sub)})
                if outcome == "gone":
                    self._repo.delete(key)
                return outcome

            subs = [(k, s) for k, s in self._repo.list() if s.owner_id is not None and s.owner_id == incident.owner_id and wanted(s)]
            if not subs:
                return Delivery(0, 0)
            with ThreadPoolExecutor(max_workers=min(8, len(subs))) as pool:
                results = list(pool.map(one, subs))
            sent, gone, failed = (results.count(k) for k in ("sent", "gone", "failed"))
            log.info("incident %s: %d sent, %d gone, %d failed", incident.id, sent, gone, failed)
            return Delivery(sent, gone + failed)
        except Exception:
            log.exception("notifications for %s failed", incident.id)
            return Delivery(0, 0)
