"""Phone and laptop notifications: who may subscribe, what is sent, and that it never disturbs alert intake."""

import base64
import json
import os
from datetime import UTC, datetime, timedelta

import http_ece
import pytest
import requests
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from app.config import Settings
from app.dependencies import get_push_sender
from app.main import create_app
from app.schemas.push import StoredSubscription
from app.services.push import MAX_AGE, WebPushSender
from scripts.make_push_key import new_key

from .conftest import OPERATOR, SUPERVISOR, WORKER, make_event

PHONE = "https://fcm.googleapis.com/fcm/send/phone-1"
LAPTOP = "https://updates.push.services.mozilla.com/wpush/v2/laptop-1"


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def browser_keys():
    private, auth = ec.generate_private_key(ec.SECP256R1()), os.urandom(16)
    return private, auth, {"p256dh": b64(private.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)), "auth": b64(auth)}


def body(endpoint: str = PHONE) -> dict:
    return {"endpoint": endpoint, "keys": browser_keys()[2]}


class FakeSender:
    public_key = "test-public-key"

    def __init__(self) -> None:
        self.sent: list[tuple[str, dict]] = []
        self.outcomes: dict[str, str] = {}

    def __call__(self, sub: StoredSubscription, message: dict) -> str:
        self.sent.append((sub.endpoint, message))
        outcome = self.outcomes.get(sub.endpoint, "sent")
        if outcome == "crash":
            raise RuntimeError("boom")
        return outcome


@pytest.fixture
def sender(app) -> FakeSender:
    fake = FakeSender()
    app.dependency_overrides[get_push_sender] = lambda: fake
    return fake


def subscribe(client, endpoint: str = PHONE, who: dict = OPERATOR) -> None:
    assert client.put("/v1/push/subscription", json=body(endpoint), headers=who).status_code == 204


# ---------------------------------------------------------------- access and set-up
@pytest.mark.parametrize("headers,status", [({}, 401), (WORKER, 401), ({"Authorization": "Bearer viewer-token"}, 403)])
def test_only_operators(client, sender, headers, status) -> None:
    assert client.get("/v1/push/config", headers=headers).status_code == status
    assert client.put("/v1/push/subscription", json=body(), headers=headers).status_code == status
    assert client.post("/v1/push/subscription/remove", json={"endpoint": PHONE}, headers=headers).status_code == status
    assert client.post("/v1/push/test", json={"endpoint": PHONE}, headers=headers).status_code == status


def test_off_without_a_key(client) -> None:
    assert client.get("/v1/push/config", headers=OPERATOR).json() == {"public_key": None}
    r = client.put("/v1/push/subscription", json=body(), headers=OPERATOR)
    assert (r.status_code, r.json()["error"]["code"]) == (503, "push_disabled")
    assert client.post("/v1/events", json=make_event(), headers=WORKER).status_code == 201  # alerts work as before


@pytest.mark.parametrize("endpoint", [
    "http://fcm.googleapis.com/fcm/send/x", "https://127.0.0.1/x", "https://metadata.google.internal/x", "https://fcm.googleapis.com.evil.test/x",
    "https://evil.test/fcm.googleapis.com", "https://user@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://evilpush.apple.com/x", "not a url", "https://[",
])
def test_only_browser_push_services_are_accepted(client, sender, push_repo, endpoint) -> None:
    assert client.put("/v1/push/subscription", json=body(endpoint), headers=OPERATOR).status_code == 422
    assert push_repo.list() == []


@pytest.mark.parametrize("endpoint", [PHONE, LAPTOP, "https://web.push.apple.com/abc", "https://wns2-par02p.notify.windows.com/w/?token=x"])
def test_every_browsers_push_service_is_accepted(client, sender, endpoint) -> None:
    subscribe(client, endpoint)


# ---------------------------------------------------------------- incidents
def test_one_notification_per_incident_on_every_device(client, sender) -> None:
    subscribe(client)
    subscribe(client)  # renewing does not double it
    subscribe(client, LAPTOP, SUPERVISOR)
    event = make_event()
    first = client.post("/v1/events", json=event, headers=WORKER)
    incident = first.json()["incident_id"]
    assert sorted(e for e, _ in sender.sent) == sorted([PHONE, LAPTOP])
    message = sender.sent[0][1]
    assert message["kind"] == "incident" and message["id"] == incident
    assert (message["camera_id"], message["zone_id"]) == (event["camera_id"], event["zone_id"])
    assert set(message) == {"kind", "id", "event_type", "camera_id", "zone_id", "occurred_at", "receipt"}

    client.post("/v1/events", json=event, headers=WORKER)  # a retry
    client.post("/v1/events", json=make_event(idempotency_key=event["idempotency_key"]), headers=WORKER)  # merged
    assert len(sender.sent) == 2


def test_failures_do_not_reach_the_worker_or_other_devices(client, sender, push_repo) -> None:
    subscribe(client, PHONE)
    subscribe(client, LAPTOP)
    sender.outcomes[PHONE] = "failed"
    assert client.post("/v1/events", json=make_event(), headers=WORKER).status_code == 201
    assert len(sender.sent) == 2 and len(push_repo.list()) == 2  # a passing fault keeps the device
    sender.outcomes[PHONE] = "crash"
    r = client.post("/v1/events", json=make_event(idempotency_key="cam-01:zone-a:another:1"), headers=WORKER)
    assert r.status_code == 201


def test_gone_and_long_unused_devices_are_removed(client, sender, push_repo) -> None:
    subscribe(client, PHONE)
    subscribe(client, LAPTOP)
    sender.outcomes[PHONE] = "gone"
    (key, old), = [(k, s) for k, s in push_repo.list() if s.endpoint == LAPTOP]
    push_repo.save(key, old.model_copy(update={"saved_at": datetime.now(UTC) - MAX_AGE - timedelta(hours=1)}))
    client.post("/v1/events", json=make_event(), headers=WORKER)
    assert [e for e, _ in sender.sent] == [PHONE]
    assert push_repo.list() == []


def test_turning_off_stops_notifications(client, sender) -> None:
    subscribe(client)
    for _ in range(2):  # repeating it is harmless
        assert client.post("/v1/push/subscription/remove", json={"endpoint": PHONE}, headers=OPERATOR).status_code == 204
    client.post("/v1/events", json=make_event(), headers=WORKER)
    assert sender.sent == []


# ---------------------------------------------------------------- test notification
def test_test_notification_goes_only_to_the_callers_device(client, sender, push_repo, repo) -> None:
    subscribe(client)
    subscribe(client, LAPTOP)
    assert client.post("/v1/push/test", json={"endpoint": PHONE}, headers=OPERATOR).status_code == 204
    assert sender.sent == [(PHONE, {"kind": "test"})]
    assert client.get("/v1/incidents", headers=OPERATOR).json()["items"] == []
    assert client.post("/v1/push/test", json={"endpoint": PHONE}, headers=SUPERVISOR).status_code == 404  # someone else's
    sender.outcomes[PHONE] = "failed"
    assert client.post("/v1/push/test", json={"endpoint": PHONE}, headers=OPERATOR).status_code == 502
    sender.outcomes[PHONE] = "gone"
    assert client.post("/v1/push/test", json={"endpoint": PHONE}, headers=OPERATOR).status_code == 404
    assert [s.endpoint for _, s in push_repo.list()] == [LAPTOP]


# ---------------------------------------------------------------- the real sender
def test_message_is_encrypted_for_the_browser_and_signed(monkeypatch) -> None:
    private, auth, keys = browser_keys()
    sub = StoredSubscription(endpoint=PHONE, **keys, uid="op-1", saved_at=datetime.now(UTC))
    seen: dict = {}

    def post(url, data=None, headers=None, timeout=None, **_):
        seen.update(url=url, data=data, headers={k.lower(): v for k, v in headers.items()}, timeout=timeout)
        r = requests.Response()
        r.status_code = seen.get("status", 201)
        return r

    monkeypatch.setattr(requests, "post", post)
    send = WebPushSender(new_key(), "https://example.test")
    assert send(sub, {"kind": "test"}) == "sent"
    assert json.loads(http_ece.decrypt(seen["data"], private_key=private, auth_secret=auth, version="aes128gcm")) == {"kind": "test"}
    assert send.public_key in seen["headers"]["authorization"]
    assert (seen["url"], seen["headers"]["urgency"], int(seen["headers"]["ttl"])) == (PHONE, "high", 3600)
    assert seen["timeout"] == 10
    for status, outcome in ((404, "gone"), (410, "gone"), (403, "failed"), (500, "failed")):
        seen["status"] = status
        assert send(sub, {"kind": "test"}) == outcome


def test_a_malformed_key_stops_the_api_at_start(monkeypatch) -> None:
    monkeypatch.setattr("app.main.get_settings", lambda: Settings(app_env="test", storage_backend="memory", vapid_private_key="nonsense"))
    with pytest.raises(Exception):
        create_app()
