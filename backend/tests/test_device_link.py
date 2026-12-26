"""Linking a second device (a phone that sends a camera) to a browser owner's private monitoring.

The bug (staging, 2026-12-26): a phone and a laptop on the same shared login are two browser profiles, so two owners
and two LiveKit rooms. The phone's camera went to its own room and never appeared on the laptop. A device link code,
made on a device the owner already uses, adds the phone's new key to that owner. Without the code nothing is shared.
"""

from datetime import UTC, datetime, timedelta

import pytest

from app.browsers import LINK_TTL_SECONDS, BrowserRegistry
from app.errors import ApiError
from app.repositories.memory import MemoryBrowserRepository

from .conftest import TestBrowser as Device
from .conftest import make_event

LAPTOP = {"Authorization": "Bearer supervisor-token", "X-Test-Browser": "laptop"}
OTHER = {"Authorization": "Bearer supervisor-token", "X-Test-Browser": "other"}


def link(client, code: str, token: str = "supervisor-token") -> tuple[Device, object]:
    """A phone with a NEW key uses `code`, signing with that key (as the website does)."""
    phone = Device()
    r = client.request("POST", "/v1/browsers/link", json={"public_key": phone.jwk, "link_code": code, "label": "Phone"},
                        headers={"Authorization": f"Bearer {token}", "X-Browser-Proof": phone.proof("POST", "/v1/browsers/link", with_jwk=True)})
    if r.status_code == 200:
        phone.browser_id = r.json()["browser_id"]
    return phone, r


def signed(client, phone: Device, method: str, path: str, **kw):
    return client.request(method, path, headers={"Authorization": "Bearer supervisor-token", "X-Browser-Proof": phone.proof(method, path)}, **kw)


def new_code(client, headers=LAPTOP) -> str:
    r = client.post("/v1/browsers/links", headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["link_code"]


def test_without_a_link_the_phone_is_a_separate_owner_in_another_room(client, runner) -> None:
    """The reproduced failure, kept as the privacy baseline: no code, no shared room."""
    client.post("/v1/live/start", json={}, headers=LAPTOP)
    laptop = client.post("/v1/live/join", json={"device": "aaaaaa"}, headers=LAPTOP).json()
    phone = client.post("/v1/live/join", json={"camera": "cam-2", "device": "bbbbbb"}, headers=OTHER).json()
    assert laptop["token"] != phone["token"]
    assert client.post("/v1/live/state", json={}, headers=OTHER).json()["state"] == "busy"


def test_linked_phone_joins_the_laptops_room_and_session(client, runner) -> None:
    client.post("/v1/live/start", json={}, headers=LAPTOP)
    phone, r = link(client, new_code(client))
    assert r.status_code == 200 and r.json()["recovery_code"] is None  # the owner's recovery code stays where it was
    laptop_pass = client.post("/v1/live/join", json={"device": "aaaaaa"}, headers=LAPTOP).json()
    phone_pass = signed(client, phone, "POST", "/v1/live/join", json={"camera": "cam-2", "device": "bbbbbb"}).json()
    assert phone_pass["token"] == laptop_pass["token"]  # same LiveKit room: the laptop sees the phone's camera
    assert phone_pass["identity"].startswith("cam-2.")  # published as its own dashboard camera, next to the laptop's
    state = signed(client, phone, "POST", "/v1/live/state", json={}).json()
    assert state["state"] == "monitoring"  # the owner's own session, not "busy"


def test_linked_phone_shares_incidents_but_another_browser_does_not(client) -> None:
    session = {"X-Worker-Key": "@session:laptop"}
    assert client.post("/v1/events", json=make_event(), headers=session).status_code == 201
    incident = client.get("/v1/incidents", headers=LAPTOP).json()["items"][0]["id"]
    phone, _ = link(client, new_code(client))
    assert signed(client, phone, "GET", f"/v1/incidents/{incident}").status_code == 200
    assert client.get(f"/v1/incidents/{incident}", headers=OTHER).status_code == 404
    assert client.get("/v1/incidents", headers=OTHER).json()["items"] == []


def test_code_works_once_and_a_wrong_or_late_code_does_nothing(client) -> None:
    code = new_code(client)
    assert link(client, code)[1].status_code == 200
    assert link(client, code)[1].json()["error"]["code"] == "invalid_link_code"  # used up
    assert link(client, "ABCDE-FGHJK")[1].status_code == 400
    assert link(client, "x")[1].status_code == 422


def test_link_code_needs_a_signed_in_owner_browser(client) -> None:
    assert client.post("/v1/browsers/links", headers={"Authorization": "Bearer supervisor-token"}).status_code == 401  # no proof
    assert client.post("/v1/browsers/links").status_code == 401  # no sign-in
    assert link(client, new_code(client), token="viewer-token")[1].status_code == 403  # a role without access


def test_forgetting_the_phone_stops_only_the_phone(client) -> None:
    phone, _ = link(client, new_code(client))
    assert signed(client, phone, "POST", "/v1/browsers/forget").status_code == 204
    assert signed(client, phone, "GET", "/v1/incidents").status_code == 401
    assert client.get("/v1/incidents", headers=LAPTOP).status_code == 200


def test_registry_rejects_expired_codes_and_existing_keys() -> None:
    now = [datetime(2026, 12, 26, 12, 0, tzinfo=UTC)]
    reg = BrowserRegistry(MemoryBrowserRepository(), clock=lambda: now[0])
    owner, _ = reg.register(Device().jwk, "laptop")
    code, expires = reg.create_link(owner.owner_id, owner.browser_id)
    assert expires - now[0] == timedelta(seconds=LINK_TTL_SECONDS)
    now[0] = expires
    with pytest.raises(ApiError) as e:
        reg.link(Device().jwk, code, "phone")
    assert e.value.code == "invalid_link_code"
    existing = Device().jwk
    reg.register(existing, "own data")
    code, _ = reg.create_link(owner.owner_id, owner.browser_id)
    with pytest.raises(ApiError) as e:
        reg.link(existing, code, "phone")  # a key with data of its own is never moved by a link
    assert e.value.code == "browser_already_set_up"


# ---------------------------------------------------------------- stopping a linked camera from the console
def test_console_can_ask_its_linked_phone_to_stop_and_the_phone_sees_it(client, runner) -> None:
    phone, _ = link(client, new_code(client))
    before = signed(client, phone, "POST", "/v1/live/state", json={}).json()["stops"]
    r = client.post("/v1/live/cameras/stop", json={"camera": "cam-2"}, headers=LAPTOP)
    assert r.status_code == 200 and r.json()["stops"] == {"cam-2": 1}
    after = signed(client, phone, "POST", "/v1/live/state", json={}).json()["stops"]
    assert before == {} and after == {"cam-2": 1}


def test_stopping_every_camera_also_ends_the_detection_session(client, runner) -> None:
    client.post("/v1/live/start", json={}, headers=LAPTOP)
    assert runner.session is not None
    r = client.post("/v1/live/cameras/stop", json={}, headers=LAPTOP).json()
    assert r["state"] == "off" and r["stops"] == {"*": 1} and runner.session is None


def test_another_browser_cannot_stop_or_see_these_cameras(client, runner) -> None:
    client.post("/v1/live/cameras/stop", json={"camera": "cam-2"}, headers=LAPTOP)
    assert client.post("/v1/live/state", json={}, headers=OTHER).json()["stops"] == {}
    client.post("/v1/live/cameras/stop", json={}, headers=OTHER)  # its own (empty) monitoring only
    assert client.post("/v1/live/state", json={}, headers=LAPTOP).json()["stops"] == {"cam-2": 1}
    assert client.post("/v1/live/cameras/stop", json={"camera": "cam-2"}, headers={"Authorization": "Bearer supervisor-token"}).status_code == 401
    assert client.post("/v1/live/cameras/stop", json={"camera": "Bad Camera"}, headers=LAPTOP).status_code == 422


def test_a_refused_start_leaves_no_session_behind(client, runner, sessions) -> None:
    from app.errors import ApiError as Refused

    def refuse(path, body=None):
        raise Refused(409, "live_refused", "No camera.")

    runner.call = refuse
    assert client.post("/v1/live/start", json={}, headers=LAPTOP).status_code == 409
    owner = client.owner["laptop"]
    assert all(s.owner_id != owner or s.ended_at is not None for s in sessions._repo._items.values())
