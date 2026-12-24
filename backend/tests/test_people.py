"""Registered People pilot: consent, cards, permissions, check-ins, incident statuses and browser isolation."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app.schemas.people import NOTICE_VERSION
from app.services.people import permission_at, polygons_overlap

from .conftest import LEGACY_WORKER, OPERATOR, load_example, make_event

A = {"Authorization": "Bearer supervisor-token", "X-Test-Browser": "a"}
B = {"Authorization": "Bearer supervisor-token", "X-Test-Browser": "b"}
WORKER_A = {"X-Worker-Key": "@session:a"}
WORKER_B = {"X-Worker-Key": "@session:b"}
CAM, ZONE = "cam-staging", "server-room"
SPOT = [{"x": 0.0, "y": 0.5}, {"x": 0.2, "y": 0.5}, {"x": 0.2, "y": 1.0}, {"x": 0.0, "y": 1.0}]
AREA = [{"x": 0.5, "y": 0.0}, {"x": 1.0, "y": 0.0}, {"x": 1.0, "y": 1.0}, {"x": 0.5, "y": 1.0}]


def now() -> datetime:
    return datetime.now(UTC)


def iso(t: datetime) -> str:
    return t.isoformat()


def set_up(client, who=A, **changes):
    zone = load_example("zone.v1.json") | {"camera_id": CAM, "zone_id": ZONE, "version": 1, "points": AREA}
    client.put(f"/v1/cameras/{CAM}/zones/{ZONE}", json=zone, headers=who)
    return client.put("/v1/people/pilot", json={"camera_id": CAM, "zone_id": ZONE, "spot": SPOT} | changes, headers=who)


def register(client, name="Test Person One", who=A) -> str:
    r = client.post("/v1/people", json={"display_name": name, "adult": True, "consent": True, "notice_version": NOTICE_VERSION}, headers=who)
    assert r.status_code == 201, r.text
    return r.json()["person_id"]


def permit(client, person, start=-60, end=60, who=A):
    return client.post(f"/v1/people/{person}/permissions", headers=who, json={
        "camera_id": CAM, "zone_id": ZONE, "valid_from": iso(now() + timedelta(minutes=start)), "valid_to": iso(now() + timedelta(minutes=end))})


def card(client, person, who=A) -> str:
    code = client.post(f"/v1/people/{person}/card", headers=who).json()["code"]
    assert code.startswith("SPX1:")
    return code.removeprefix("SPX1:")


class Camera:
    """The GPU worker of one monitoring session, as worker/nigah_worker/checkin.py and publisher.py send."""

    def __init__(self, client, worker=WORKER_A) -> None:
        self.client, self.worker, self.session = client, worker, "s20261224" + uuid.uuid4().hex[:4]

    def check_in(self, track: int, token: str, at: datetime | None = None) -> str:
        checkin = uuid.uuid4().hex
        r = self.client.post(f"/v1/worker/cameras/{CAM}/check-ins", headers=self.worker, json={
            "checkin_id": checkin, "session": self.session, "track_id": track, "read_at": iso(at or now()), "token": token})
        assert r.status_code == 204 and r.content == b"", r.text
        return checkin

    def enter(self, track: int, checkin: str | None = None, reason: str | None = None, at: datetime | None = None, report=True, visit="") -> str:
        """One entry: the event first (it must always alert), then the identity report. Returns the incident ID."""
        at = at or now()
        event = make_event(camera_id=CAM, zone_id=ZONE, track_id=track, occurred_at=iso(at), evidence=None,
                           idempotency_key=f"{CAM}:{ZONE}:{self.session}:{track}:restricted_zone_entry{visit}")
        del event["evidence"]
        r = self.client.post("/v1/events", json=event, headers=self.worker)
        assert r.status_code in (200, 201), r.text
        if report:
            assert self.report(event, checkin, reason).status_code == 204
        return r.json()["incident_id"]

    def report(self, event, checkin, reason=None, track=None):
        return self.client.post(f"/v1/worker/cameras/{CAM}/entries", headers=self.worker, json={
            "event_id": event["event_id"], "idempotency_key": event["idempotency_key"], "zone_id": ZONE, "session": self.session,
            "track_id": event["track_id"] if track is None else track, "occurred_at": event["occurred_at"], "checkin_id": checkin,
            "reason": reason or ("linked" if checkin else "no_check_in")})


def identity(client, incident, who=A):
    r = client.get(f"/v1/identity?ids={incident}", headers=who)
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    return items[0] if items else None


@pytest.fixture
def pilot(client):
    assert set_up(client).status_code == 200
    return client


# ---------------------------------------------------------------- the three statuses
def test_valid_permission(pilot) -> None:
    person = register(pilot)
    assert permit(pilot, person).status_code == 201
    cam = Camera(pilot)
    got = identity(pilot, cam.enter(1, cam.check_in(1, card(pilot, person))))
    assert (got["status"], got["permission"], got["person_name"], got["evidence"]) == ("valid_permission", "valid", "Test Person One", "printed_qr")


def test_registration_alone_gives_no_permission(pilot) -> None:
    person = register(pilot)
    cam = Camera(pilot)
    got = identity(pilot, cam.enter(1, cam.check_in(1, card(pilot, person))))
    assert (got["status"], got["permission"], got["person_name"]) == ("invalid_permission", "none", "Test Person One")


def test_not_started_and_revoked_permissions_are_invalid(pilot) -> None:
    cam = Camera(pilot)
    early = register(pilot, "Early")
    permit(pilot, early, 30, 60)
    assert identity(pilot, cam.enter(1, cam.check_in(1, card(pilot, early))))["permission"] == "not_started"

    out = register(pilot, "Revoked")
    prm = permit(pilot, out).json()["permission_id"]
    assert pilot.post(f"/v1/people/{out}/permissions/{prm}/revoke", headers=A).json()["revoked_at"]
    got = identity(pilot, cam.enter(2, cam.check_in(2, card(pilot, out))))
    assert (got["status"], got["permission"]) == ("invalid_permission", "revoked")


def test_permission_is_checked_for_the_moment_of_entry() -> None:
    from app.schemas.people import Permission

    t = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)
    p = Permission(permission_id="p", person_id="x", camera_id=CAM, zone_id=ZONE, valid_from=t, valid_to=t + timedelta(hours=8), created_at=t - timedelta(days=1))
    at = lambda when, perm=p: permission_at([perm], CAM, ZONE, when)[0]  # noqa: E731
    assert [at(t - timedelta(seconds=1)), at(t), at(t + timedelta(hours=8) - timedelta(seconds=1)), at(t + timedelta(hours=8))] == ["not_started", "valid", "valid", "expired"]
    gone = p.model_copy(update={"revoked_at": t + timedelta(hours=1)})
    assert [at(t, gone), at(t + timedelta(hours=1), gone)] == ["valid", "revoked"]
    late = p.model_copy(update={"created_at": t + timedelta(hours=2)})
    assert at(t + timedelta(hours=1), late) == "none"  # given after the entry: it cannot clear it
    assert permission_at([p], CAM, "other-zone", t)[0] == "none" and permission_at([p], "cam-2", ZONE, t)[0] == "none"


def test_expired_permission(pilot) -> None:
    """The entry is an hour from now (allowed clock difference: no), so end the permission right after giving it."""
    person = register(pilot)
    permit(pilot, person, -60, 1)
    cam, later = Camera(pilot), now() + timedelta(minutes=2)
    got = identity(pilot, cam.enter(1, cam.check_in(1, card(pilot, person)), at=later))
    assert (got["status"], got["permission"]) == ("invalid_permission", "expired")


@pytest.mark.parametrize("reason", ["no_check_in", "check_in_expired", "track_lost", "people_too_close", "card_seen_twice"])
def test_every_doubt_shows_not_confirmed_without_a_name(pilot, reason) -> None:
    got = identity(pilot, Camera(pilot).enter(1, reason=reason))
    assert (got["status"], got["reason"], got["person_name"], got["permission"]) == ("not_confirmed", reason, None, None)


def test_no_report_at_all_shows_not_confirmed(pilot) -> None:
    """The identity part failed or is late: the incident is there and says so."""
    incident = Camera(pilot).enter(1, report=False)
    assert (identity(pilot, incident)["status"], identity(pilot, incident)["reason"]) == ("not_confirmed", "entry_not_checked")


# ---------------------------------------------------------------- every entry alerts; someone follows the cardholder
class Pushes:
    def __init__(self) -> None:
        self.sent = []

    public_key = "k"

    def __call__(self, sub, message):
        self.sent.append(message)
        return "sent"


@pytest.fixture
def pushes(app, pilot):
    from app.dependencies import get_push_sender

    sender = Pushes()
    app.dependency_overrides[get_push_sender] = lambda: sender
    r = pilot.put("/v1/push/subscription", headers=A, json={"endpoint": "https://fcm.googleapis.com/fcm/send/a", "keys": {"p256dh": "B" * 87, "auth": "A" * 22}})
    assert r.status_code == 204, r.text
    return sender


def test_someone_who_follows_the_cardholder_is_not_confirmed(pilot, pushes) -> None:
    person = register(pilot)
    permit(pilot, person)
    cam = Camera(pilot)
    checkin = cam.check_in(1, card(pilot, person))
    holder, follower = cam.enter(1, checkin), cam.enter(2, at=now() + timedelta(seconds=2))
    assert holder != follower
    assert identity(pilot, holder)["status"] == "valid_permission"
    got = identity(pilot, follower)
    assert (got["status"], got["person_name"], got["reason"]) == ("not_confirmed", None, "no_check_in")
    assert [m["id"] for m in pushes.sent] == [holder, follower]  # two people, two notifications, permission or not


def test_the_cardholders_check_in_cannot_be_used_for_the_follower(pilot) -> None:
    person = register(pilot)
    permit(pilot, person)
    cam = Camera(pilot)
    checkin = cam.check_in(1, card(pilot, person))
    assert identity(pilot, cam.enter(2, checkin))["reason"] == "check_in_mismatch"  # another track
    other_run = Camera(pilot)
    assert identity(pilot, other_run.enter(1, checkin))["reason"] == "check_in_mismatch"  # same number, other session


def test_a_valid_permission_never_stops_the_alert_and_a_push_has_no_name(pilot, pushes) -> None:
    person = register(pilot, "Very Private Name")
    permit(pilot, person)
    cam = Camera(pilot)
    incident = cam.enter(1, cam.check_in(1, card(pilot, person)))
    assert identity(pilot, incident)["status"] == "valid_permission"
    stored = pilot.get(f"/v1/incidents/{incident}", headers=A).json()
    assert stored["status"] == "new" and "Very Private Name" not in str(stored) + str(pushes.sent) and len(pushes.sent) == 1


def test_one_doubtful_entry_makes_the_incident_doubtful(pilot) -> None:
    person = register(pilot)
    permit(pilot, person)
    cam = Camera(pilot)
    checkin = cam.check_in(1, card(pilot, person))
    incident = cam.enter(1, checkin)
    assert cam.enter(1, checkin) == incident and identity(pilot, incident)["status"] == "valid_permission"
    assert cam.enter(1, reason="track_lost") == incident
    assert identity(pilot, incident)["status"] == "not_confirmed"


def test_a_repeated_report_changes_nothing(pilot) -> None:
    person = register(pilot)
    permit(pilot, person)
    cam = Camera(pilot)
    checkin = cam.check_in(1, card(pilot, person))
    event = make_event(camera_id=CAM, zone_id=ZONE, track_id=1, occurred_at=iso(now()), idempotency_key=f"{CAM}:{ZONE}:{cam.session}:1:restricted_zone_entry")
    incident = pilot.post("/v1/events", json=event, headers=WORKER_A).json()["incident_id"]
    cam.report(event, checkin)
    cam.report(event, None, "track_lost")
    assert (identity(pilot, incident)["status"], identity(pilot, incident)["entries"]) == ("valid_permission", 1)


# ---------------------------------------------------------------- cards and consent
def test_a_new_card_ends_the_old_one(pilot) -> None:
    person = register(pilot)
    permit(pilot, person)
    old, new = card(pilot, person), card(pilot, person)
    cam = Camera(pilot)
    assert identity(pilot, cam.enter(1, cam.check_in(1, old)))["reason"] == "unknown_card"
    assert identity(pilot, cam.enter(2, cam.check_in(2, new)))["status"] == "valid_permission"
    pilot.post(f"/v1/people/{person}/card/cancel", headers=A)
    assert identity(pilot, cam.enter(3, cam.check_in(3, new)))["reason"] == "unknown_card"


@pytest.mark.parametrize("change", [{"consent": False}, {"adult": False}, {"consent": None}, {"display_name": "  "}, {"notice_version": "old"}, {"cnic": "123"}])
def test_registration_needs_consent_from_an_adult(pilot, change) -> None:
    body = {"display_name": "X", "adult": True, "consent": True, "notice_version": NOTICE_VERSION} | change
    assert pilot.post("/v1/people", json=body, headers=A).status_code == 422


def test_withdrawing_consent_erases_the_name_card_and_permissions(pilot, app) -> None:
    from app.dependencies import get_document_store

    person = register(pilot, "Erase Me")
    permit(pilot, person)
    token = card(pilot, person)
    cam = Camera(pilot)
    checkin = cam.check_in(1, token)
    incident = cam.enter(1, checkin)
    assert pilot.post(f"/v1/people/{person}/withdraw", headers=A).json()["display_name"] is None
    assert (identity(pilot, incident)["status"], identity(pilot, incident)["reason"]) == ("not_confirmed", "person_withdrawn")
    assert identity(pilot, cam.enter(2, cam.check_in(2, token)))["reason"] == "unknown_card"
    assert permit(pilot, person).status_code == 409 and pilot.post(f"/v1/people/{person}/card", headers=A).status_code == 409
    everything = str(app.dependency_overrides[get_document_store]()._docs)
    assert "Erase Me" not in everything and token not in everything


# ---------------------------------------------------------------- operator review
def test_operator_review(pilot) -> None:
    person = register(pilot)
    permit(pilot, person)
    cam = Camera(pilot)
    incident = cam.enter(1, cam.check_in(1, card(pilot, person)))
    review = lambda verdict: pilot.post(f"/v1/incidents/{incident}/identity/review", json={"verdict": verdict}, headers=OPERATOR).json()  # noqa: E731
    assert (review("same_person")["status"], review("same_person")["review"]["verdict"]) == ("valid_permission", "same_person")
    for verdict in ("different_person", "cannot_tell"):
        got = review(verdict)
        assert (got["status"], got["reason"], got["person_name"]) == ("not_confirmed", "operator_rejected", None)


def test_review_cannot_turn_an_unlinked_entry_into_a_person(pilot) -> None:
    incident = Camera(pilot).enter(1)
    r = pilot.post(f"/v1/incidents/{incident}/identity/review", json={"verdict": "same_person"}, headers=A)
    assert r.status_code == 409 and identity(pilot, incident)["status"] == "not_confirmed"


# ---------------------------------------------------------------- one camera, one zone
def test_the_spot_must_be_outside_the_zone(client) -> None:
    assert set_up(client, spot=AREA).json()["error"]["code"] == "spot_in_zone"
    crossing = [{"x": 0.4, "y": 0.4}, {"x": 0.6, "y": 0.4}, {"x": 0.6, "y": 0.6}, {"x": 0.4, "y": 0.6}]
    assert set_up(client, spot=crossing).status_code == 422
    assert set_up(client, zone_id="nowhere").status_code == 404


def test_polygons_overlap() -> None:
    sq = lambda x, y, s: [(x, y), (x + s, y), (x + s, y + s), (x, y + s)]  # noqa: E731
    assert polygons_overlap(sq(0, 0, 1), sq(0.2, 0.2, 0.1)) and polygons_overlap(sq(0.2, 0.2, 0.1), sq(0, 0, 1))
    assert polygons_overlap(sq(0, 0, 0.5), sq(0.3, 0.3, 0.5)) and polygons_overlap(sq(0, 0, 0.5), sq(0, 0, 0.5))
    assert not polygons_overlap(sq(0, 0, 0.4), sq(0.5, 0.5, 0.4)) and not polygons_overlap(sq(0, 0, 0.45), sq(0.5, 0, 0.5))


def test_other_zones_make_no_identity_claim(pilot) -> None:
    r = pilot.post("/v1/events", json=make_event(camera_id=CAM, zone_id="other-zone", occurred_at=iso(now())), headers=WORKER_A)
    assert r.status_code == 201 and identity(pilot, r.json()["incident_id"]) is None
    person = register(pilot)
    body = {"camera_id": CAM, "zone_id": "other-zone", "valid_from": iso(now()), "valid_to": iso(now() + timedelta(hours=1))}
    assert pilot.post(f"/v1/people/{person}/permissions", json=body, headers=A).json()["error"]["code"] == "not_the_pilot_zone"


@pytest.mark.parametrize(("start", "end"), [(-120, -60), (60, 30), (0, 60 * 24 * 91)])
def test_permission_times_are_checked(pilot, start, end) -> None:
    assert permit(pilot, register(pilot), start, end).status_code == 422


def test_worker_gets_the_spot_but_never_a_name(pilot) -> None:
    register(pilot, "Secret Name")
    r = pilot.get(f"/v1/worker/cameras/{CAM}/check-in", headers=WORKER_A)
    assert r.json() == {"camera_id": CAM, "enabled": True, "zone_id": ZONE, "spot": SPOT}
    assert pilot.get("/v1/worker/cameras/cam-2/check-in", headers=WORKER_A).json()["enabled"] is False


# ---------------------------------------------------------------- isolation between browsers on one login
def test_another_browser_sees_and_changes_nothing(pilot) -> None:
    person = register(pilot, "Only In A")
    prm = permit(pilot, person).json()["permission_id"]
    token = card(pilot, person)
    cam = Camera(pilot)
    incident = cam.enter(1, cam.check_in(1, token))

    assert pilot.get("/v1/people", headers=B).json()["items"] == [] and pilot.get("/v1/people/pilot", headers=B).json() is None
    assert identity(pilot, incident, B) is None
    until = {"camera_id": CAM, "zone_id": ZONE, "valid_from": iso(now()), "valid_to": iso(now() + timedelta(hours=1))}
    for path, body in [(f"/v1/people/{person}/withdraw", None), (f"/v1/people/{person}/card", None), (f"/v1/people/{person}/card/cancel", None),
                       (f"/v1/people/{person}/permissions", until), (f"/v1/people/{person}/permissions/{prm}/revoke", None),
                       (f"/v1/incidents/{incident}/identity/review", {"verdict": "same_person"})]:
        r = pilot.post(path, json=body, headers=B)
        assert r.status_code == 404 and "Only In A" not in r.text, (path, r.status_code)
    assert identity(pilot, incident)["status"] == "valid_permission"

    # A's card shown to B's camera is an unknown card there, even with the same camera and zone names.
    set_up(pilot, B)
    cam_b = Camera(pilot, WORKER_B)
    got = identity(pilot, cam_b.enter(1, cam_b.check_in(1, token)), B)
    assert (got["status"], got["reason"], got["person_name"]) == ("not_confirmed", "unknown_card", None)


def test_only_supervisors_manage_people(pilot) -> None:
    assert pilot.get("/v1/people", headers=OPERATOR).status_code == 403
    assert pilot.post("/v1/people", json={}, headers=OPERATOR).status_code == 403


def test_reports_need_a_monitoring_session(pilot) -> None:
    body = {"checkin_id": "0" * 32, "session": "s1", "track_id": 1, "read_at": iso(now()), "token": "A" * 26}
    assert pilot.post(f"/v1/worker/cameras/{CAM}/check-ins", json=body, headers=LEGACY_WORKER).status_code == 403
    assert pilot.post(f"/v1/worker/cameras/{CAM}/check-ins", json=body, headers=A).status_code in (401, 503)


# ---------------------------------------------------------------- a staging server next to an older one
def test_collection_prefix_applies_once_and_only_to_top_level_names() -> None:
    from google.auth.credentials import AnonymousCredentials

    from app.repositories.firestore import PrefixedClient

    db = PrefixedClient(project="demo", credentials=AnonymousCredentials())
    db.prefix = "staging_"
    assert db.collection("incidents").document("i").collection("events").document("e").path == "staging_incidents/i/events/e"
    db.prefix = ""
    assert db.collection("incidents").document("i").path == "incidents/i"
