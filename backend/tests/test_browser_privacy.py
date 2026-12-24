"""Private monitoring per browser profile on one shared login (docs/proposals/member-accounts.md, revision 3).

Browser "a" and browser "b" both sign in with the SAME login (same Firebase UID). Only the browser whose monitoring
session made an incident, snapshot or preview may see it, in lists and by direct link.
"""

import time
import uuid

import pytest

from app.dependencies import get_session_registry
from app.repositories.memory import MemorySessionRepository
from app.services.sessions import SessionRegistry, room_for

from .conftest import LEGACY_WORKER, make_event

LOGIN = {"Authorization": "Bearer supervisor-token"}  # the shared login, used by both browsers
A = {**LOGIN, "X-Test-Browser": "a"}
B = {**LOGIN, "X-Test-Browser": "b"}
A_WORKER = {"X-Worker-Key": "@session:a"}
JPEG = b"\xff\xd8\xff\xe0" + b"\x80" * 200 + b"\xff\xd9"


def raise_incident(client, camera="cam-staging", worker=A_WORKER):
    """The GPU worker of a session sends an alert and its snapshot, as live/cloud_worker.py does."""
    event_id = str(uuid.uuid4())
    uri = f"evidence/{camera}/{event_id}.jpg"
    r = client.post("/v1/events", json=make_event(event_id=event_id, camera_id=camera, idempotency_key=f"{camera}:z:{event_id}",
                                                  evidence={"kind": "snapshot", "uri": uri}), headers=worker)
    assert r.status_code == 201, r.text
    put = client.put(f"/v1/worker/{uri}", content=JPEG, headers={**worker, "Content-Type": "image/jpeg"})
    assert put.status_code == 201
    return r.json()["incident_id"], uri


# ---------------------------------------------------------------- the acceptance scenario
def test_only_the_browser_that_monitored_sees_its_incident_snapshot_and_preview(client) -> None:
    incident_id, uri = raise_incident(client)
    client.put("/v1/worker/cameras/cam-staging/preview", content=JPEG, headers={**A_WORKER, "Content-Type": "image/jpeg"})

    # Browser A: everything is there.
    assert [i["id"] for i in client.get("/v1/incidents", headers=A).json()["items"]] == [incident_id]
    assert client.get(f"/v1/incidents/{incident_id}", headers=A).status_code == 200
    assert client.get(f"/v1/{uri}", headers=A).content == JPEG
    assert client.get("/v1/cameras/cam-staging/preview", headers=A).status_code == 200

    # Browser B, same login: nothing in lists, and "not found" by direct link, exactly like a missing ID.
    assert client.get("/v1/incidents", headers=B).json()["items"] == []
    for method, path in [("GET", f"/v1/incidents/{incident_id}"), ("POST", f"/v1/incidents/{incident_id}/acknowledge"),
                         ("GET", f"/v1/{uri}"), ("GET", "/v1/cameras/cam-staging/preview")]:
        r = client.request(method, path, headers=B)
        assert r.status_code == 404, (method, path, r.status_code)
    missing = client.get("/v1/incidents/inc_" + "0" * 24, headers=B)
    assert missing.json()["error"]["code"] == client.get(f"/v1/incidents/{incident_id}", headers=B).json()["error"]["code"]

    # B's acknowledge did not change A's incident.
    assert client.get(f"/v1/incidents/{incident_id}", headers=A).json()["status"] == "new"


def test_direct_links_without_this_browser_are_refused(client) -> None:
    incident_id, uri = raise_incident(client)
    # The address bar sends no sign-in at all; curl with the shared login but no browser proof is refused too.
    assert client.get(f"/v1/{uri}").status_code == 401
    r = client.get(f"/v1/{uri}", headers=LOGIN)
    assert r.status_code == 401 and r.json()["error"]["code"] == "browser_proof_required"
    assert client.get(f"/v1/incidents/{incident_id}", headers=LOGIN).status_code == 401


def test_monitoring_data_survives_the_session_ending(client, sessions) -> None:
    incident_id, uri = raise_incident(client)
    client.post("/v1/worker/session/end", headers=A_WORKER)
    assert client.get(f"/v1/{uri}", headers=A).status_code == 200
    assert client.get(f"/v1/incidents/{incident_id}", headers=A).status_code == 200
    assert client.get(f"/v1/{uri}", headers=B).status_code == 404


def test_the_same_event_keys_of_two_browsers_are_two_incidents(client) -> None:
    event = make_event()
    a = client.post("/v1/events", json=event, headers=A_WORKER).json()["incident_id"]
    b = client.post("/v1/events", json={**event, "event_id": str(uuid.uuid4())}, headers={"X-Worker-Key": "@session:b"}).json()["incident_id"]
    assert a != b
    assert [i["id"] for i in client.get("/v1/incidents", headers=A).json()["items"]] == [a]
    assert [i["id"] for i in client.get("/v1/incidents", headers=B).json()["items"]] == [b]


def test_laptop_worker_data_has_no_owner_and_is_shown_to_no_browser(client) -> None:
    incident_id, uri = raise_incident(client, worker=LEGACY_WORKER)
    for h in (A, B):
        assert client.get("/v1/incidents", headers=h).json()["items"] == []
        assert client.get(f"/v1/incidents/{incident_id}", headers=h).status_code == 404
        assert client.get(f"/v1/{uri}", headers=h).status_code == 404


def test_a_cursor_from_another_browser_is_refused(client) -> None:
    for _ in range(3):
        raise_incident(client)
    cursor = client.get("/v1/incidents?limit=1", headers=A).json()["next_cursor"]
    assert cursor
    assert client.get(f"/v1/incidents?cursor={cursor}", headers=B).status_code == 400


def test_zones_belong_to_each_browsers_cameras(client) -> None:
    from .test_zones_api import zone

    assert client.put("/v1/cameras/cam-demo-plaza/zones/zone-south-lawn", json=zone(), headers=A).status_code == 201
    assert client.get("/v1/cameras/cam-demo-plaza/zones", headers=B).json()["zones"] == []
    assert client.get("/v1/cameras/cam-demo-plaza/zones/zone-south-lawn", headers=B).status_code == 404
    # B's camera with the same name is a different camera: its version 1 is a new zone.
    assert client.put("/v1/cameras/cam-demo-plaza/zones/zone-south-lawn", json=zone(), headers=B).status_code == 201
    assert [z["zone_id"] for z in client.get("/v1/worker/cameras/cam-demo-plaza/zones", headers=A_WORKER).json()["zones"]] == ["zone-south-lawn"]


# ---------------------------------------------------------------- browser proofs
def unknown_kid_proof(browser) -> str:
    real = browser.browser_id
    browser.browser_id = "X" * len(real)
    try:
        return browser.proof("GET", "/v1/incidents")
    finally:
        browser.browser_id = real


@pytest.mark.parametrize("change", ["no_proof", "other_path", "other_method", "expired", "unknown_kid", "garbage"])
def test_bad_proofs_are_refused(client, change) -> None:
    a = client.browser("a")
    proof = {
        "no_proof": None,
        "other_path": a.proof("GET", "/v1/incidents/inc_" + "1" * 24),
        "other_method": a.proof("POST", "/v1/incidents"),
        "expired": a.proof("GET", "/v1/incidents", t=time.time() - 120),
        "unknown_kid": unknown_kid_proof(a),
        "garbage": "not.a.proof",
    }[change]
    r = client.get("/v1/incidents", headers={**LOGIN, **({"X-Browser-Proof": proof} if proof else {})})
    assert r.status_code == 401


def test_an_expired_proof_tells_the_server_time(client) -> None:
    a = client.browser("a")
    r = client.get("/v1/incidents", headers={**LOGIN, "X-Browser-Proof": a.proof("GET", "/v1/incidents", t=time.time() - 600)})
    assert r.json()["error"]["code"] == "browser_proof_expired"
    assert abs(r.json()["error"]["details"]["server_time"] - time.time()) < 5


def test_a_proof_works_once(client) -> None:
    a = client.browser("a")
    proof = a.proof("GET", "/v1/incidents")
    assert client.get("/v1/incidents", headers={**LOGIN, "X-Browser-Proof": proof}).status_code == 200
    again = client.get("/v1/incidents", headers={**LOGIN, "X-Browser-Proof": proof})
    assert again.status_code == 401 and again.json()["error"]["code"] == "browser_proof_reused"


def test_a_proof_copied_from_browser_a_is_useless_for_another_request(client) -> None:
    incident_id, _ = raise_incident(client)
    a = client.browser("a")
    copied = a.proof("GET", "/v1/incidents")  # what B could copy from A's devtools
    assert client.get(f"/v1/incidents/{incident_id}", headers={**LOGIN, "X-Browser-Proof": copied}).status_code == 401


def test_a_proof_still_needs_the_sign_in(client) -> None:
    a = client.browser("a")
    assert client.get("/v1/incidents", headers={"X-Browser-Proof": a.proof("GET", "/v1/incidents")}).status_code == 401


def test_registration_must_be_signed_by_the_key_it_registers(client) -> None:
    from .conftest import TestBrowser

    new, other = TestBrowser(), TestBrowser()
    proof = other.proof("POST", "/v1/browsers", with_jwk=True)
    r = client.post("/v1/browsers", json={"public_key": new.jwk}, headers={**LOGIN, "X-Browser-Proof": proof})
    assert r.status_code == 401


def test_registering_again_returns_no_new_recovery_code(client) -> None:
    a = client.browser("a")
    assert a.recovery_code and len(a.recovery_code) == 24
    r = client.post("/v1/browsers", json={"public_key": a.jwk}, headers={**LOGIN, "X-Browser-Proof": a.proof("POST", "/v1/browsers", with_jwk=True)})
    assert r.status_code == 200 and r.json()["recovery_code"] is None and r.json()["browser_id"] == a.browser_id


def test_every_monitoring_data_endpoint_needs_this_browser(client) -> None:
    """Deny by default: an endpoint that serves monitoring data and forgets the browser check fails here."""
    from app.api.routes import v1

    open_for_signed_in = {("POST", "/v1/browsers"), ("POST", "/v1/browsers/recover"),
                          ("POST", "/v1/team/join"),  # like the two above: signed by the new key it carries
                          ("GET", "/v1/push/config"),
                          ("POST", "/v1/push/receipt"),  # returns nothing; a service worker has no key, only its one-time token
                          ("POST", "/v1/push/subscription/remove"), ("GET", "/v1/cameras/{camera_id}/live")}
    checked = 0
    for route in v1.routes:
        path = getattr(route, "path", "")
        if not path.startswith("/v1/") or path.startswith("/v1/worker/") or path == "/v1/events":  # worker routes: ingest tokens
            continue
        for method in sorted(route.methods - {"HEAD", "OPTIONS"}):
            if (method, path) in open_for_signed_in:
                continue
            url = (path.replace("{incident_id}", "inc_" + "0" * 24).replace("{camera_id}", "cam-1").replace("{zone_id}", "z-1")
                   .replace("{file_name}", str(uuid.uuid4()) + ".jpg")
                   .replace("{person_id}", "per_" + "0" * 24).replace("{permission_id}", "prm_" + "0" * 24))
            r = client.request(method, url, headers=LOGIN, json={})
            assert r.status_code == 401 and r.json()["error"]["code"] == "browser_proof_required", (method, path, r.status_code)
            checked += 1
    assert checked >= 26


# ---------------------------------------------------------------- sign-out, forget and recovery
def test_signing_out_and_in_again_keeps_access(client) -> None:
    """Signing out does not touch the browser key, so the same profile sees its data after signing in again."""
    incident_id, _ = raise_incident(client)
    # (sign-out is a Firebase-only step in the browser; the key stays in the profile)
    assert client.get(f"/v1/incidents/{incident_id}", headers=A).status_code == 200


def test_forget_then_recover_in_a_new_browser(client) -> None:
    incident_id, uri = raise_incident(client)
    old = client.browser("a")
    code = old.recovery_code
    assert client.post("/v1/browsers/forget", headers=A).status_code == 204
    r = client.get("/v1/incidents", headers=A)
    assert r.status_code == 401 and r.json()["error"]["code"] == "browser_not_registered"

    # A new profile ("c") registers on its own first: it has no data.
    assert client.get("/v1/incidents", headers={**LOGIN, "X-Test-Browser": "fresh"}).json()["items"] == []

    from .conftest import TestBrowser

    new = TestBrowser()
    rec = client.post("/v1/browsers/recover", json={"public_key": new.jwk, "recovery_code": code},
                      headers={**LOGIN, "X-Browser-Proof": new.proof("POST", "/v1/browsers/recover", with_jwk=True)})
    assert rec.status_code == 200 and rec.json()["recovery_code"] not in (None, code)
    new.browser_id = rec.json()["browser_id"]
    client.browsers["c"] = new
    C = {**LOGIN, "X-Test-Browser": "c"}
    assert client.get(f"/v1/incidents/{incident_id}", headers=C).status_code == 200
    assert client.get(f"/v1/{uri}", headers=C).content == JPEG

    # The used code no longer works.
    another = TestBrowser()
    again = client.post("/v1/browsers/recover", json={"public_key": another.jwk, "recovery_code": code},
                        headers={**LOGIN, "X-Browser-Proof": another.proof("POST", "/v1/browsers/recover", with_jwk=True)})
    assert again.status_code == 400


def test_recovery_moves_data_away_from_the_old_browser(client) -> None:
    incident_id, _ = raise_incident(client)
    code = client.browser("a").recovery_code
    from .conftest import TestBrowser

    new = TestBrowser()
    client.post("/v1/browsers/recover", json={"public_key": new.jwk, "recovery_code": code},
                headers={**LOGIN, "X-Browser-Proof": new.proof("POST", "/v1/browsers/recover", with_jwk=True)})
    assert client.get(f"/v1/incidents/{incident_id}", headers=A).status_code == 401  # the old key is revoked


def test_a_browser_with_its_own_data_cannot_take_over_another(client) -> None:
    raise_incident(client, worker={"X-Worker-Key": "@session:b"})
    code = client.browser("a").recovery_code
    b = client.browsers["b"]
    r = client.post("/v1/browsers/recover", json={"public_key": b.jwk, "recovery_code": code},
                    headers={**LOGIN, "X-Browser-Proof": b.proof("POST", "/v1/browsers/recover", with_jwk=True)})
    assert r.status_code == 409


# ---------------------------------------------------------------- sessions and LiveKit
def test_live_monitoring_is_private_to_the_starting_browser(client, runner) -> None:
    started = client.post("/v1/live/start", headers=A).json()
    assert started["state"] == "monitoring" and started["id"]
    session = runner.session
    assert session["owner"] == client.owner["a"] and session["room"] == room_for(client.owner["a"])

    # B sees only that no GPU is free: not the session, its id or its text.
    assert client.post("/v1/live/state", headers=B).json() == {"state": "busy", "text": "No GPU is free right now. Try again later."}
    assert client.post("/v1/live/start", headers=B).json()["state"] == "busy"
    assert runner.session["owner"] == client.owner["a"], "B did not replace A's session"
    # B cannot stop A's session.
    client.post("/v1/live/stop", headers=B)
    assert runner.session is not None

    # LiveKit passes are for the caller's own room only.
    assert client.post("/v1/live/join", json={"camera": "", "device": "abc123"}, headers=B).json()["token"] == f"pass-for-{room_for(client.owner['b'])}"
    assert client.post("/v1/live/join", json={"camera": "cam-staging", "device": "abc123"}, headers=A).json()["token"] == f"pass-for-{room_for(client.owner['a'])}"

    # The session's ingest token stores data as A's.
    token = session["token"]
    r = client.post("/v1/events", json=make_event(), headers={"X-Worker-Key": token})
    assert r.status_code == 201
    assert client.get(f"/v1/incidents/{r.json()['incident_id']}", headers=A).status_code == 200
    assert client.get(f"/v1/incidents/{r.json()['incident_id']}", headers=B).status_code == 404

    assert client.post("/v1/live/stop", headers=A).json()["state"] == "off"


def test_ingest_token_stops_working_after_the_session_ends(app, client, runner) -> None:
    app.dependency_overrides[get_session_registry] = lambda: strict
    strict = SessionRegistry(MemorySessionRepository(), grace_seconds=0)
    client._sessions = strict
    client.post("/v1/live/start", headers=A)
    token = runner.session["token"]
    assert client.post("/v1/events", json=make_event(), headers={"X-Worker-Key": token}).status_code == 201
    client.post("/v1/live/stop", headers=A)
    time.sleep(0.01)
    r = client.post("/v1/events", json=make_event(), headers={"X-Worker-Key": token})
    assert r.status_code == 401
    assert client.put("/v1/worker/evidence/cam-1/" + str(uuid.uuid4()) + ".jpg", content=JPEG,
                      headers={"X-Worker-Key": token, "Content-Type": "image/jpeg"}).status_code == 401


def test_a_made_up_session_token_is_refused(client) -> None:
    assert client.post("/v1/events", json=make_event(), headers={"X-Worker-Key": "ses_" + "0" * 24 + ".guess"}).status_code == 401


def test_live_monitoring_off_when_no_runner_is_configured(app, client) -> None:
    from app.dependencies import get_live_runner

    app.dependency_overrides[get_live_runner] = lambda: None
    assert client.post("/v1/live/start", headers=A).status_code == 503


# ---------------------------------------------------------------- notifications
def test_notifications_go_only_to_the_owning_browsers_devices(app, client, push_repo) -> None:
    from app.dependencies import get_push_sender

    sent: list[str] = []

    def fake_send(sub, message):
        sent.append(sub.endpoint)
        return "sent"

    fake_send.public_key = "BPUBLIC"
    app.dependency_overrides[get_push_sender] = lambda: fake_send
    keys = {"p256dh": "B" + "A" * 86, "auth": "A" * 22}
    for who, h in (("a", A), ("b", B)):
        r = client.put("/v1/push/subscription", json={"endpoint": f"https://fcm.googleapis.com/fcm/send/{who}", "keys": keys}, headers=h)
        assert r.status_code == 204, r.text
    raise_incident(client)
    assert sent == ["https://fcm.googleapis.com/fcm/send/a"]
