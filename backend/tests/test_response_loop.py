"""The response loop end to end through the API: teams, answering, escalation, SOS and monitoring that stops."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app.browsers import INVITE_LIFETIME, MAX_WRONG_INVITES
from app.dependencies import (
    get_push_sender,
    get_push_service,
    get_response_service,
)
from app.services.evidence import EvidenceService
from app.services.push import PushService
from app.services.response import RESTORE_GRACE, ResponseService, ResponseState

from .conftest import LEGACY_WORKER, TestBrowser, make_event
from .test_push_api import FakeSender, body

LOGIN = {"Authorization": "Bearer supervisor-token"}  # signed in, without a browser key
GATE = {**LOGIN, "X-Test-Browser": "gate"}
STRANGER = {**LOGIN, "X-Test-Browser": "stranger"}
SESSION = {"X-Worker-Key": "@session:gate"}
JPEG = b"\xff\xd8\xff" + b"x" * 40 + b"\xff\xd9"
WHERE = {"latitude": 24.86, "longitude": 67.01, "accuracy_m": 12.0, "taken_at": "2026-12-25T01:00:00Z"}


class Clock:
    def __init__(self) -> None:
        self.offset = 0.0

    def now(self) -> datetime:
        return datetime.now(UTC) + timedelta(seconds=self.offset)

    def mono(self) -> float:
        return 1000.0 + self.offset


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def sender(app) -> FakeSender:
    fake = FakeSender()
    app.dependency_overrides[get_push_sender] = lambda: fake
    return fake


@pytest.fixture
def make_loop(app, repo, push_repo, hub, browsers, preview_store, evidence_repo, sessions, clock, sender):
    """A response service on the same storage; a new state is a restarted API process."""
    def make(state: ResponseState) -> ResponseService:
        push = PushService(push_repo, sender, "key", clock.now)
        return ResponseService(repo, push, hub, browsers, preview_store, EvidenceService(evidence_repo), sessions, state, 30, 15, clock.now, clock.mono)
    return make


@pytest.fixture
def loop(app, make_loop, response_state) -> ResponseService:
    service = make_loop(response_state)
    app.dependency_overrides[get_response_service] = lambda: service
    return service


def endpoint(name: str) -> str:
    return f"https://fcm.googleapis.com/fcm/send/{name}"


def join(client, name: str, role: str = "responder", inviter: dict = GATE, notify: bool = True) -> dict:
    """A second phone joins with a code, exactly as the website does it."""
    code = client.post("/v1/team/invite", headers=inviter).json()["code"]
    b = TestBrowser()
    r = client.post("/v1/team/join", json={"public_key": b.jwk, "invite_code": code.lower(), "label": name.title(), "role": role},
                    headers={**LOGIN, "X-Browser-Proof": b.proof("POST", "/v1/team/join", with_jwk=True)})
    assert r.status_code == 200, r.text
    b.browser_id = r.json()["browser_id"]
    client.browsers[name] = b
    headers = {**LOGIN, "X-Test-Browser": name}
    if notify:
        assert client.put("/v1/push/subscription", json=body(endpoint(name)), headers=headers).status_code == 204
    return headers


def alert(client) -> str:
    r = client.post("/v1/events", json=make_event(), headers=SESSION)
    assert r.status_code == 201, r.text
    return r.json()["incident_id"]


def frame(client, camera: str = "cam-1") -> None:
    assert client.put(f"/v1/worker/cameras/{camera}/preview", content=JPEG, headers={**SESSION, "Content-Type": "image/jpeg"}).status_code == 204


def get(client, incident_id: str, who: dict = GATE) -> dict:
    return client.get(f"/v1/incidents/{incident_id}", headers=who).json()


def kinds(incident: dict) -> list[str]:
    return [t["kind"] for t in incident["timeline"]]


def told(sender) -> list[str]:
    names = sorted(e.rsplit("/", 1)[1] for e, _ in sender.sent)
    sender.sent.clear()
    return names


# ---------------------------------------------------------------- team
def test_a_joined_device_shares_the_data_and_a_stranger_does_not(client, loop) -> None:
    guard = join(client, "guard")
    incident = alert(client)
    assert get(client, incident, guard)["id"] == incident
    assert client.get(f"/v1/incidents/{incident}", headers=STRANGER).status_code == 404
    team = client.get("/v1/team", headers=guard).json()
    assert [(d["label"], d["this_device"], d["notifications"]) for d in team["devices"]] == [("gate", False, False), ("Guard", True, True)]
    assert len(client.get("/v1/team", headers=STRANGER).json()["devices"]) == 1


def test_an_invite_works_once_and_expires(client, loop, browsers) -> None:
    code = client.post("/v1/team/invite", headers=GATE).json()["code"]

    def use(code: str) -> int:
        b = TestBrowser()
        return client.post("/v1/team/join", json={"public_key": b.jwk, "invite_code": code, "label": "X", "role": "backup"},
                           headers={**LOGIN, "X-Browser-Proof": b.proof("POST", "/v1/team/join", with_jwk=True)}).status_code

    assert use(code) == 200
    assert use(code) == 400
    late = client.post("/v1/team/invite", headers=GATE).json()["code"]
    real, browsers._clock = browsers._clock, lambda: datetime.now(UTC) + INVITE_LIFETIME + timedelta(seconds=1)
    assert use(late) == 400
    browsers._clock = real
    for _ in range(MAX_WRONG_INVITES):
        last = use("AAAA-AAAA")
    assert last == 429


def test_joining_needs_a_sign_in_and_a_new_key(client, loop) -> None:
    code = client.post("/v1/team/invite", headers=GATE).json()["code"]
    b = client.browser("stranger")  # already has data of its own: joining must not hide it
    request = {"json": {"public_key": b.jwk, "invite_code": code, "label": "X", "role": "backup"}}
    proof = lambda: {"X-Browser-Proof": b.proof("POST", "/v1/team/join", with_jwk=True)}  # noqa: E731
    assert client.post("/v1/team/join", headers=proof(), **request).status_code == 401
    assert client.post("/v1/team/join", headers={**LOGIN, **proof()}, **request).status_code == 409


def test_a_removed_device_loses_data_and_notifications(client, loop, sender) -> None:
    guard = join(client, "guard")
    guard_id = client.browsers["guard"].browser_id
    assert client.post(f"/v1/team/{guard_id}/remove", headers=STRANGER).status_code == 404
    assert client.post(f"/v1/team/{guard_id}/remove", headers=GATE).status_code == 204
    assert client.get("/v1/incidents", headers=guard).status_code == 401
    alert(client)
    assert told(sender) == []


def test_a_forgotten_device_is_not_notified_even_if_its_subscription_stayed(client, loop, sender) -> None:
    guard = join(client, "guard")
    assert client.post("/v1/browsers/forget", headers=guard).status_code == 204
    alert(client)
    assert told(sender) == []


def test_name_and_role(client, loop) -> None:
    r = client.put("/v1/browsers/me", json={"label": " Main gate ", "role": "backup"}, headers=GATE)
    assert (r.json()["label"], r.json()["role"]) == ("Main gate", "backup")
    assert client.get("/v1/browsers/me", headers=GATE).json()["label"] == "Main gate"
    assert client.put("/v1/browsers/me", json={"label": "  ", "role": "backup"}, headers=GATE).status_code == 422


# ---------------------------------------------------------------- answer and escalate
def test_answered_alert_never_escalates(client, loop, sender, clock) -> None:
    guard, _ = join(client, "guard"), join(client, "chair", "backup")
    incident = alert(client)
    assert told(sender) == ["guard"]  # the backup is not disturbed yet
    r = client.post(f"/v1/incidents/{incident}/acknowledge", headers=guard)
    assert (r.json()["acknowledged_by_label"], r.json()["escalate_at"]) == ("Guard", None)
    assert told(sender) == ["chair"]  # "answered" goes to the others
    clock.offset = 3600
    loop.tick()
    assert told(sender) == [] and kinds(get(client, incident)) == ["opened", "notified", "acknowledged"]


def test_unanswered_alert_reaches_everyone_repeats_and_ends_honestly(client, loop, sender, clock) -> None:
    join(client, "guard"), join(client, "chair", "backup")
    incident = alert(client)
    told(sender)
    clock.offset = 29
    loop.tick()
    assert told(sender) == []
    clock.offset = 31
    loop.tick()
    assert told(sender) == ["chair", "guard"]
    loop.tick()
    assert told(sender) == []  # once per deadline
    for clock.offset in (95, 220):
        loop.tick()
        assert told(sender) == ["chair", "guard"]
    clock.offset = 400
    loop.tick()
    found = get(client, incident)
    assert told(sender) == [] and found["escalate_at"] is None and found["status"] == "new"
    assert (found["escalation_level"], kinds(found)[-1]) == (3, "unanswered")
    assert found["timeline"][1] | {"at": ""} == {"at": "", "kind": "notified", "by": None, "detail": "responders", "devices": 1, "failed": 0, "ms": None}


def test_a_deadline_survives_a_restart(client, loop, make_loop, sender, clock) -> None:
    join(client, "guard")
    incident = alert(client)
    told(sender)
    clock.offset = 45  # the API was down when the deadline passed
    restarted = make_loop(ResponseState(submit=lambda fn, *a: fn(*a)))
    restarted.tick()
    assert told(sender) == ["guard"] and get(client, incident)["escalation_level"] == 1


def test_storage_failure_is_retried(client, loop, repo, sender, clock, monkeypatch) -> None:
    join(client, "guard")
    alert(client)
    told(sender)
    loop.tick()
    clock.offset = 31
    real = repo.update
    monkeypatch.setattr(repo, "update", lambda *_: 1 / 0)
    loop.tick()
    assert told(sender) == []
    monkeypatch.setattr(repo, "update", real)
    clock.offset = 37
    loop.tick()
    assert told(sender) == ["guard"]


def test_two_people_answer_at_once_and_the_first_is_kept(client, loop, sender) -> None:
    a, b = join(client, "guard"), join(client, "chair")
    incident = alert(client)
    told(sender)
    client.post(f"/v1/incidents/{incident}/acknowledge", headers=a)
    again = client.post(f"/v1/incidents/{incident}/acknowledge", headers=b).json()
    assert again["acknowledged_by_label"] == "Guard" and told(sender) == ["chair"]


def test_outcome_closes_the_loop_once(client, loop) -> None:
    guard = join(client, "guard")
    incident = alert(client)
    url = f"/v1/incidents/{incident}/resolve"
    client.post(f"/v1/incidents/{incident}/acknowledge", headers=guard)
    r = client.post(url, json={"outcome": "false_alert", "note": "Delivery"}, headers=guard).json()
    assert (r["review_outcome"], r["resolved_by_label"], kinds(r)[-1], r["timeline"][-1]["detail"]) == ("false_alert", "Guard", "resolved", "Delivery")
    assert client.post(url, json={"outcome": "confirmed"}, headers=GATE).json()["review_outcome"] == "false_alert"
    assert client.post(url, json={"outcome": "confirmed"}, headers=STRANGER).status_code == 404
    assert client.post(url, json={"outcome": "thief"}, headers=GATE).status_code == 422


def test_laptop_worker_incidents_do_not_escalate(client, loop, repo) -> None:
    r = client.post("/v1/events", json=make_event(), headers=LEGACY_WORKER)
    assert repo.get_any(r.json()["incident_id"]).escalate_at is None


def test_without_notifications_the_loop_still_escalates(client, app, response_state, repo, clock, hub, browsers, preview_store, evidence_repo, sessions, push_repo) -> None:
    service = ResponseService(repo, PushService(push_repo, None, None), hub, browsers, preview_store, EvidenceService(evidence_repo), sessions,
                              response_state, 30, 15, clock.now, clock.mono)
    app.dependency_overrides[get_response_service] = lambda: service
    app.dependency_overrides[get_push_service] = lambda: PushService(push_repo, None, None)
    incident = alert(client)
    clock.offset = 31
    service.tick()
    assert kinds(get(client, incident)) == ["opened", "escalated"]


# ---------------------------------------------------------------- SOS
def test_sos_reaches_everyone_else_and_a_retry_is_one_incident(client, loop, sender) -> None:
    guard, _ = join(client, "guard"), join(client, "chair", "backup")
    frame(client)
    press = {"client_id": str(uuid.uuid4()), "location": WHERE}
    first = client.post("/v1/sos", json=press, headers=guard)
    again = client.post("/v1/sos", json=press, headers=guard)
    assert (first.status_code, again.status_code) == (201, 200) and first.json()["id"] == again.json()["id"]
    assert told(sender) == ["chair"]  # not back to the person who pressed it
    sos = get(client, first.json()["id"])
    assert (sos["event_type"], sos["raised_by_label"], sos["location"]["accuracy_m"], sos["camera_id"]) == ("sos", "Guard", 12.0, "cam-1")
    assert client.get("/v1/" + sos["evidence"][0]["uri"], headers=GATE).content == JPEG
    assert client.get(f"/v1/incidents/{sos['id']}", headers=STRANGER).status_code == 404
    assert client.get("/v1/incidents?event_type=sos", headers=GATE).json()["items"][0]["id"] == sos["id"]


def test_sos_without_camera_or_location(client, loop) -> None:
    sos = client.post("/v1/sos", json={"client_id": str(uuid.uuid4())}, headers=GATE).json()
    assert (sos["camera_id"], sos["evidence"], sos["location"]) == ("", [], None)
    late = client.post(f"/v1/sos/{sos['id']}/location", json={"location": WHERE}, headers=GATE)
    assert late.json()["location"]["latitude"] == 24.86
    guard = join(client, "guard")
    assert client.post(f"/v1/sos/{sos['id']}/location", json={"location": WHERE}, headers=guard).status_code == 404


def test_only_someone_else_answers_an_sos_and_the_sender_can_cancel(client, loop, sender, clock) -> None:
    guard = join(client, "guard")
    sos = client.post("/v1/sos", json={"client_id": str(uuid.uuid4()), "location": WHERE}, headers=GATE).json()["id"]
    r = client.post(f"/v1/incidents/{sos}/acknowledge", headers=GATE)
    assert r.status_code == 409 and r.json()["error"]["code"] == "own_sos"
    told(sender)
    clock.offset = 31
    loop.tick()
    assert told(sender) == ["guard"]
    done = client.post(f"/v1/incidents/{sos}/resolve", json={"outcome": "false_alert"}, headers=GATE).json()
    assert kinds(done)[-1] == "cancelled" and done["location"] is None and sender.sent[-1][1]["cancelled"] is True
    told(sender)
    clock.offset = 500
    loop.tick()
    assert told(sender) == []
    assert client.post(f"/v1/incidents/{sos}/acknowledge", headers=guard).json()["acknowledged_by_label"] == "gate"


# ---------------------------------------------------------------- monitoring that stops
def status(client) -> list[tuple[str, str]]:
    return [(c["camera_id"], c["state"]) for c in client.get("/v1/monitoring/status", headers=GATE).json()["cameras"]]


def incidents(client) -> list[dict]:
    return client.get("/v1/incidents", headers=GATE).json()["items"]


def test_silence_raises_one_alert_and_frames_coming_back_end_it(client, loop, sender, clock) -> None:
    join(client, "guard")
    assert status(client) == []
    frame(client)
    clock.offset = 14
    loop.tick()
    assert status(client) == [("cam-1", "active")] and incidents(client) == []
    clock.offset = 16
    loop.tick()
    loop.tick()
    [found] = incidents(client)
    assert (found["event_type"], found["camera_id"], len(found["evidence"])) == ("monitoring_stopped", "cam-1", 1)
    assert told(sender) == ["guard"] and status(client) == [("cam-1", "stopped")]
    frame(client)
    clock.offset = 25
    loop.tick()
    [found] = incidents(client)
    assert (found["escalate_at"], kinds(found)[-1], status(client)) == (None, "monitoring_restored", [("cam-1", "active")])


def test_a_deliberate_stop_is_not_an_alarm(client, loop, runner, clock) -> None:
    client.post("/v1/live/start", headers=GATE)
    token = runner.session["token"]

    def send(camera: str) -> None:
        client.put(f"/v1/worker/cameras/{camera}/preview", content=JPEG, headers={"X-Worker-Key": token, "Content-Type": "image/jpeg"})

    send("cam-1"), send("cam-2")
    assert client.post("/v1/live/cameras/cam-2/stopped", headers=GATE).status_code == 204
    send("cam-2")  # still on its way when the camera was turned off
    assert status(client) == [("cam-1", "active")]
    client.post("/v1/live/stop", headers=GATE)
    send("cam-1")
    client.post("/v1/worker/session/end", headers={"X-Worker-Key": token})
    clock.offset = 100
    loop.tick()
    assert incidents(client) == [] and status(client) == []


def test_a_session_that_ends_by_itself_is_an_alarm_at_once(client, loop) -> None:
    frame(client)
    client.post("/v1/worker/session/end", headers=SESSION)
    assert [i["event_type"] for i in incidents(client)] == ["monitoring_stopped"]


def test_a_restarted_api_still_notices_a_dead_worker(client, loop, make_loop, clock) -> None:
    frame(client)
    restarted = make_loop(ResponseState(submit=lambda fn, *a: fn(*a)))
    clock.offset = 5
    restarted.tick()
    clock.offset = RESTORE_GRACE
    restarted.tick()
    assert incidents(client) == []
    clock.offset = 5 + RESTORE_GRACE + 1
    restarted.tick()
    assert [i["event_type"] for i in incidents(client)] == ["monitoring_stopped"]


def test_resolving_it_stops_showing_the_camera(client, loop, clock) -> None:
    frame(client)
    clock.offset = 16
    loop.tick()
    [found] = incidents(client)
    client.post(f"/v1/incidents/{found['id']}/resolve", json={"outcome": "confirmed"}, headers=GATE)
    assert status(client) == []


def test_the_timer_runs_with_the_server(app, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    from app import main

    ticks = []
    monkeypatch.setattr(main, "response_service_for", lambda _: type("S", (), {"tick": lambda self: ticks.append(1)})())
    with TestClient(app) as c:
        for _ in range(3):
            c.get("/health")
        import time
        time.sleep(0.1)
    assert ticks


# ---------------------------------------------------------------- a picture that shows nothing, and proof drills
def frame(client, picture: str | None = None):
    return client.put("/v1/worker/cameras/cam-1/preview", content=JPEG, headers={**SESSION, "Content-Type": "image/jpeg", **({"X-Picture": picture} if picture else {})})


def checks(incident: dict) -> dict:
    return {c["name"]: c["state"] for c in incident["checks"]}


def drill_now(client) -> dict:
    return client.post("/v1/drills", json={"camera_id": "cam-1"}, headers=GATE)


def report(client, drill_id: str, outcome: str = "entered", headers=SESSION):
    return client.post(f"/v1/worker/drills/{drill_id}", json={"outcome": outcome, "pictures": 6, "seen": 6, "score": 0.9, "zone_id": "gate"}, headers=headers)


@pytest.mark.parametrize("problem", ["frozen", "dark", "covered"])
def test_frames_that_show_nothing_are_not_monitoring(client, loop, problem) -> None:
    frame(client)
    frame(client, problem)
    loop.tick()
    loop.tick()
    camera = client.get("/v1/monitoring/status", headers=GATE).json()["cameras"][0]
    assert (camera["state"], camera["problem"]) == ("stopped", problem)
    found = client.get("/v1/incidents", headers=GATE).json()["items"]
    assert [i["event_type"] for i in found] == ["monitoring_stopped"] and found[0]["message"]
    frame(client, problem)  # still bad after somebody closed it: shown, but not a second alert
    client.post(f"/v1/incidents/{found[0]['id']}/resolve", json={"outcome": "confirmed"}, headers=GATE)
    frame(client, problem)
    loop.tick()
    assert len(client.get("/v1/incidents", headers=GATE).json()["items"]) == 1
    frame(client)
    assert client.get("/v1/monitoring/status", headers=GATE).json()["cameras"][0]["state"] == "active"


def test_drill_proves_every_link(client, loop, sender) -> None:
    client.put("/v1/push/subscription", json=body(endpoint("gate")), headers=GATE)
    assert "X-Drill" not in frame(client).headers
    r = drill_now(client)
    assert r.status_code == 201 and checks(r.json()) == {"camera": "passed", "picture": "passed", "detector": "pending", "alert": "pending", "phone": "pending", "person": "pending"}
    assert drill_now(client).status_code == 200  # one at a time
    assert sender.sent == []  # nobody is alerted before the detector has found the test person
    drill_id = frame(client).headers["X-Drill"]
    assert report(client, drill_id, headers={"X-Worker-Key": "@session:stranger"}).status_code == 404
    assert report(client, drill_id).status_code == 204
    assert "X-Drill" not in frame(client).headers and report(client, drill_id).status_code == 404
    message = sender.sent[-1][1]
    assert message["event_type"] == "drill"
    now = client.get(f"/v1/incidents/{r.json()['id']}", headers=GATE).json()
    assert (checks(now)["alert"], checks(now)["phone"]) == ("passed", "pending")  # accepted by the push service is not enough
    for _ in range(2):
        assert client.post("/v1/push/receipt", json={"receipt": message["receipt"]}).status_code == 204
    done = client.post(f"/v1/incidents/{now['id']}/acknowledge", headers=GATE).json()
    assert set(checks(done).values()) == {"passed"} and done["resolved_at"]
    assert [t["kind"] for t in done["timeline"]].count("delivered") == 1


@pytest.mark.parametrize("outcome", ["not_seen", "not_entered", "no_zones", "error"])
def test_drill_names_a_blind_detector(client, loop, sender, outcome) -> None:
    frame(client)
    drill = drill_now(client).json()
    report(client, frame(client).headers["X-Drill"], outcome)
    now = client.get(f"/v1/incidents/{drill['id']}", headers=GATE).json()
    assert checks(now) == {"camera": "passed", "picture": "passed", "detector": "failed", "alert": "skipped", "phone": "skipped", "person": "skipped"}
    assert now["resolved_at"] and now["checks"][2]["detail"] and sender.sent == []


def test_drill_on_a_dead_or_blind_camera_fails_at_once(client, loop) -> None:
    assert checks(drill_now(client).json())["camera"] == "failed"
    frame(client)
    frame(client, "covered")
    assert checks(drill_now(client).json())["picture"] == "failed"


def test_drill_without_a_worker_answer_fails_even_after_a_restart(client, loop, make_loop, clock) -> None:
    frame(client)
    drill = drill_now(client).json()
    clock.offset = 21
    make_loop(ResponseState(submit=lambda fn, *args: fn(*args))).tick()
    now = client.get(f"/v1/incidents/{drill['id']}", headers=GATE).json()
    assert checks(now)["detector"] == "failed" and now["resolved_at"]


def test_drill_nobody_answers_and_no_phone_shows(client, loop, clock) -> None:
    client.put("/v1/push/subscription", json=body(endpoint("gate")), headers=GATE)
    frame(client)
    drill = drill_now(client).json()
    report(client, frame(client).headers["X-Drill"])
    for t in (31, 92):
        clock.offset = t
        loop.tick()
    now = client.get(f"/v1/incidents/{drill['id']}", headers=GATE).json()
    assert (checks(now)["phone"], checks(now)["person"]) == ("failed", "failed") and now["resolved_at"]


def test_a_receipt_works_for_real_alerts_and_unknown_ones_say_nothing(client, loop, sender) -> None:
    client.put("/v1/push/subscription", json=body(endpoint("gate")), headers=GATE)
    incident = client.post("/v1/events", json=make_event(), headers=SESSION).json()["incident_id"]
    assert client.post("/v1/push/receipt", json={"receipt": "A" * 22}).status_code == 204
    client.post("/v1/push/receipt", json={"receipt": sender.sent[-1][1]["receipt"]})
    assert client.get(f"/v1/incidents/{incident}", headers=GATE).json()["timeline"][-1]["kind"] == "delivered"
