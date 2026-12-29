"""Registered People: consent and enrolment, permissions by zone/day/time in the site's time zone, the identity
decision on an entry (identified / uncertain / unknown / no evidence), operator review, deletion, the retired QR
records, and browser isolation. Faces come from a fake engine with chosen embeddings; real-model accuracy is measured
separately (docs/requirements.md §9)."""

import base64
import json
import math
import uuid
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.dependencies import get_document_store, get_face_engine
from app.schemas.people import FACE_MODEL, NOTICE_VERSION, FaceSample, Permission
from app.services.faces import FoundFace, unit
from app.services.people import decide, in_window, permission_at

from .conftest import load_example, make_event

A = {"Authorization": "Bearer supervisor-token", "X-Test-Browser": "a"}
B = {"Authorization": "Bearer supervisor-token", "X-Test-Browser": "b"}
OPERATOR_A = {"Authorization": "Bearer operator-token", "X-Test-Browser": "a"}
WORKER_A = {"X-Worker-Key": "@session:a"}
CAM, ZONE, OTHER_ZONE = "cam-staging", "server-room", "store-room"
AREA = [{"x": 0.5, "y": 0.0}, {"x": 1.0, "y": 0.0}, {"x": 1.0, "y": 1.0}, {"x": 0.5, "y": 1.0}]
KARACHI = ZoneInfo("Asia/Karachi")


def now() -> datetime:
    return datetime.now(UTC)


def iso(t: datetime) -> str:
    return t.isoformat()


# ---------------------------------------------------------------- embeddings: person k is the axis k, plus noise
def face_of(k: int, noise: float = 0.0, other: int = 127) -> list[float]:
    """A unit vector at cosine about cos(atan(noise)) from person k's axis, tilted toward axis `other`."""
    v = [0.0] * 128
    v[k], v[other] = 1.0, noise
    return unit(v)


def mix(k: int, j: int, wk: float, wj: float) -> list[float]:
    v = [0.0] * 128
    v[k], v[j] = wk, wj
    return unit(v)


class FakeFaces:
    """A 'photo' is JSON: {"faces": [[embedding, width_px, score], ...]}."""

    model = FACE_MODEL

    def faces(self, image: bytes):
        try:
            data = json.loads(image)
        except ValueError as e:
            raise ValueError("not a picture") from e
        return [FoundFace(unit(e), w, s, b"\xff\xd8fake-face\xff\xd9") for e, w, s in data["faces"]]


def photo(*faces) -> bytes:
    return json.dumps({"faces": [list(f) for f in faces]}).encode()


@pytest.fixture
def faces(app):
    app.dependency_overrides[get_face_engine] = lambda: FakeFaces()
    return app


@pytest.fixture
def site(client, faces):
    for zone in (ZONE, OTHER_ZONE):
        z = load_example("zone.v1.json") | {"camera_id": CAM, "zone_id": zone, "version": 1, "points": AREA}
        assert client.put(f"/v1/cameras/{CAM}/zones/{zone}", json=z, headers=A).status_code in (200, 201)
    assert client.put("/v1/people/site", json={"time_zone": "Asia/Karachi"}, headers=A).status_code == 200
    return client


def register(client, name="Test Person One", role="contractor", who=A) -> str:
    r = client.post("/v1/people", json={"display_name": name, "role": role, "adult": True, "consent": True, "notice_version": NOTICE_VERSION, "test_identity": True}, headers=who)
    assert r.status_code == 201, r.text
    return r.json()["person_id"]


def enrol(client, person, embedding, width=120, score=0.95, who=A):
    return client.post(f"/v1/people/{person}/faces", content=photo((embedding, width, score)), headers=who | {"Content-Type": "image/jpeg"})


def permit(client, person, zone=ZONE, days=(0, 1, 2, 3, 4, 5, 6), start="00:00", end="24:00", valid=(-60, 60), who=A):
    return client.post(f"/v1/people/{person}/permissions", headers=who, json={
        "camera_id": CAM, "zone_id": zone, "days": list(days), "start": start, "end": end,
        "valid_from": iso(now() + timedelta(minutes=valid[0])), "expires_at": iso(now() + timedelta(minutes=valid[1]))})


class Camera:
    """The GPU worker of one monitoring session, as worker/nigah_worker/faces.py and publisher.py send."""

    def __init__(self, client, worker=WORKER_A, zone=ZONE) -> None:
        self.client, self.worker, self.zone, self.session = client, worker, zone, "s20261227" + uuid.uuid4().hex[:4]

    def enter(self, track: int, samples=(), outcome=None, at: datetime | None = None, report=True, crop=True, model=FACE_MODEL):
        """One entry: the event first (it must alert whatever happens next), then the face evidence."""
        at = at or now()
        event = make_event(camera_id=CAM, zone_id=self.zone, track_id=track, occurred_at=iso(at), evidence=None,
                           idempotency_key=f"{CAM}:{self.zone}:{self.session}:{track}:restricted_zone_entry")
        del event["evidence"]
        r = self.client.post("/v1/events", json=event, headers=self.worker)
        assert r.status_code in (200, 201), r.text
        self.event = event
        if report:
            assert self.report(event, samples, outcome, crop, model).status_code == 204
        return r.json()["incident_id"]

    def report(self, event, samples=(), outcome=None, crop=True, model=FACE_MODEL):
        return self.client.post(f"/v1/worker/cameras/{CAM}/identity", headers=self.worker, json={
            "event_id": event["event_id"], "idempotency_key": event["idempotency_key"], "zone_id": event["zone_id"], "session": self.session,
            "track_id": event["track_id"], "occurred_at": event["occurred_at"], "model": model,
            "outcome": outcome or ("faces" if samples else "no_face"),
            "faces": [{"embedding": e, "width_px": w, "score": 0.9, "seen_at": event["occurred_at"]} for e, w in samples],
            "crop_jpeg_b64": base64.b64encode(b"\xff\xd8probe\xff\xd9").decode() if crop and samples else None})


def identity(client, incident, who=A, detail=False):
    if detail:
        r = client.get(f"/v1/incidents/{incident}/identity", headers=who)
        return r.json() if r.status_code == 200 else None
    r = client.get(f"/v1/identity?ids={incident}", headers=who)
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    return items[0] if items else None


@pytest.fixture
def worker_person(site):
    """One enrolled contractor (axis 0), allowed in the server room every day, any time, for the next hour."""
    person = register(site)
    assert enrol(site, person, face_of(0)).status_code == 201
    assert permit(site, person).status_code == 201
    return person


# ---------------------------------------------------------------- the pure rules
def test_window_days_hours_and_midnight() -> None:
    mon_9 = datetime(2026, 12, 28, 9, 0, tzinfo=KARACHI)  # a Monday
    assert in_window(mon_9, [0], "08:00", "17:00")
    assert not in_window(mon_9, [1], "08:00", "17:00")
    assert not in_window(mon_9.replace(hour=17), [0], "08:00", "17:00")  # the end is excluded
    assert in_window(mon_9.replace(hour=23), [0], "22:00", "06:00")  # night shift starting Monday
    assert in_window(mon_9 + timedelta(days=1, hours=-6), [0], "22:00", "06:00")  # Tuesday 03:00 belongs to Monday's shift
    assert not in_window(mon_9 + timedelta(days=1, hours=-6), [1], "22:00", "06:00")
    assert in_window(mon_9.replace(hour=23, minute=59), [0], "00:00", "24:00")


def _perm(**kw) -> Permission:
    t = datetime(2026, 12, 28, 4, 0, tzinfo=UTC)  # Monday 09:00 in Karachi
    base = dict(permission_id="prm_" + "0" * 24, person_id="per_" + "0" * 24, camera_id=CAM, zone_id=ZONE, days=[0], start="08:00",
                end="17:00", valid_from=t - timedelta(days=1), expires_at=t + timedelta(days=1), created_at=t - timedelta(days=2))
    return Permission(**(base | kw))


def test_permission_at_the_entry_time_in_the_site_time_zone() -> None:
    t = datetime(2026, 12, 28, 4, 0, tzinfo=UTC)  # 09:00 in Karachi, 04:00 in UTC
    assert permission_at([_perm()], CAM, ZONE, t, KARACHI)[0] == "authorised"
    assert permission_at([_perm()], CAM, ZONE, t, ZoneInfo("UTC"))[0] == "outside_hours"  # the time zone decides
    assert permission_at([_perm()], CAM, OTHER_ZONE, t, KARACHI)[0] == "wrong_zone"
    assert permission_at([_perm(expires_at=t)], CAM, ZONE, t, KARACHI)[0] == "expired"
    assert permission_at([_perm(valid_from=t + timedelta(minutes=1))], CAM, ZONE, t, KARACHI)[0] == "not_started"
    assert permission_at([_perm(revoked_at=t - timedelta(seconds=1))], CAM, ZONE, t, KARACHI)[0] == "revoked"
    assert permission_at([_perm(revoked_at=t + timedelta(seconds=1))], CAM, ZONE, t, KARACHI)[0] == "authorised"  # revoked later
    assert permission_at([_perm(created_at=t + timedelta(seconds=1))], CAM, ZONE, t, KARACHI)[0] == "no_permission"  # given later
    assert permission_at([], CAM, ZONE, t, KARACHI)[0] == "no_permission"
    # One expired permission here and one valid one elsewhere: the one for this zone is the useful answer.
    both = [_perm(expires_at=t), _perm(permission_id="prm_" + "1" * 24, zone_id=OTHER_ZONE)]
    assert permission_at(both, CAM, ZONE, t, KARACHI)[0] == "expired"


def S(embedding, width=80) -> FaceSample:
    return FaceSample(embedding=embedding, width_px=width, score=0.9, seen_at=now())


def test_decide_names_only_clear_agreeing_evidence() -> None:
    gallery = {"p0": [face_of(0)], "p1": [face_of(1)]}
    assert decide([S(face_of(0, 0.5)), S(face_of(0, 0.6))], gallery)[:3] == ("identified", "match", "p0")
    status, reason, pid, cand, *_ = decide([S(face_of(0, 1.2))], gallery)  # one sample at cos 0.64: clear enough alone
    assert (status, pid) == ("identified", "p0")
    status, reason, pid, cand, *_ = decide([S(face_of(0, 1.5))], gallery)  # cos 0.55: one sample is not enough
    assert (status, reason, pid, cand) == ("uncertain", "one_sample", None, "p0")
    between = mix(0, 1, 1.0, 0.95)  # almost as close to p1 as to p0
    assert decide([S(between), S(between)], gallery)[:4] == ("uncertain", "close_to_another_person", None, "p0")
    weak = face_of(0, 2.0)  # cos 0.45
    assert decide([S(weak), S(weak)], gallery)[:4] == ("uncertain", "low_score", None, "p0")
    stranger = face_of(5)
    assert decide([S(stranger), S(stranger)], gallery)[:3] == ("unknown", "no_match", None)
    assert decide([S(stranger)], {})[:2] == ("unknown", "no_one_enrolled")
    assert decide([S(face_of(0), width=30)], gallery)[:2] == ("no_evidence", "face_too_small")
    assert decide([], gallery)[:2] == ("no_evidence", "no_face")
    # two samples that disagree: the second best counts, so one lucky frame cannot name someone
    assert decide([S(face_of(0)), S(stranger)], gallery)[0] == "unknown"
    assert math.isclose(decide([S(face_of(0, 0.5)), S(face_of(0, 0.5))], gallery)[4], 0.8944, abs_tol=1e-3)


# ---------------------------------------------------------------- registration, consent, enrolment
def test_register_needs_role_consent_and_the_current_notice(site) -> None:
    body = {"display_name": "X", "adult": True, "consent": True, "notice_version": NOTICE_VERSION, "test_identity": True}
    assert site.post("/v1/people", json=body, headers=A).status_code == 422  # no role
    assert site.post("/v1/people", json=body | {"role": "staff", "notice_version": "2026-12-24"}, headers=A).status_code == 422
    assert site.post("/v1/people", json=body | {"role": "staff", "consent": False}, headers=A).status_code == 422
    assert site.post("/v1/people", json=body | {"role": "visitor"}, headers=A).status_code == 422
    assert site.post("/v1/people", json=body | {"role": "staff"}, headers=OPERATOR_A).status_code == 403  # operators cannot


def test_enrolment_takes_one_clear_face_of_one_person(site) -> None:
    person = register(site)
    other = register(site, "Test Person Two")
    assert enrol(site, other, face_of(1)).status_code == 201
    no_face = site.post(f"/v1/people/{person}/faces", content=photo(), headers=A | {"Content-Type": "image/jpeg"})
    assert no_face.json()["error"]["code"] == "no_face"
    two = site.post(f"/v1/people/{person}/faces", content=photo((face_of(0), 120, 0.95), (face_of(2), 120, 0.95)), headers=A | {"Content-Type": "image/jpeg"})
    assert two.json()["error"]["code"] == "several_faces"
    assert enrol(site, person, face_of(0), width=60).json()["error"]["code"] == "face_unclear"
    assert enrol(site, person, face_of(1, 0.3)).json()["error"]["code"] == "looks_like_someone_else"
    assert site.post(f"/v1/people/{person}/faces", content=b"not json", headers=A | {"Content-Type": "image/jpeg"}).status_code == 415
    assert site.post(f"/v1/people/{person}/faces", content=photo(), headers=A | {"Content-Type": "text/plain"}).status_code == 415
    r = enrol(site, person, face_of(0))
    assert r.status_code == 201 and "embedding" not in r.json()
    face_id = r.json()["face_id"]
    listed = next(p for p in site.get("/v1/people", headers=A).json()["items"] if p["person_id"] == person)
    assert [f["face_id"] for f in listed["faces"]] == [face_id] and "embedding" not in json.dumps(listed)
    assert site.get(f"/v1/people/{person}/faces/{face_id}/image", headers=A).content.startswith(b"\xff\xd8")
    assert site.get(f"/v1/people/{person}/faces/{face_id}/image", headers=B).status_code == 404


def test_enrolment_is_off_without_the_face_models(client) -> None:
    person = register(client)
    r = enrol(client, person, face_of(0))
    assert r.status_code == 503 and r.json()["error"]["code"] == "face_matching_unavailable"


def test_permission_needs_a_saved_zone_and_sane_times(site) -> None:
    person = register(site)
    assert permit(site, person, zone="no-such-zone").status_code == 404
    assert permit(site, person, valid=(-60, -30)).status_code == 422  # already expired
    assert permit(site, person, start="09:00", end="09:00").status_code == 422
    assert permit(site, person, days=()).status_code == 422
    assert permit(site, person, valid=(0, 60 * 24 * 400)).status_code == 422  # longer than a year
    r = permit(site, person, days=(4, 0, 0), start="22:00", end="06:00")
    assert r.status_code == 201 and r.json()["days"] == [0, 4]


def test_site_time_zone_must_be_known(site) -> None:
    assert site.put("/v1/people/site", json={"time_zone": "Mars/Base"}, headers=A).status_code == 422
    assert site.get("/v1/people/site", headers=B).json()["time_zone"] == "Asia/Karachi"  # B's own default


# ---------------------------------------------------------------- scenarios
def test_authorised_person_in_permitted_zone_and_time(site, worker_person) -> None:
    cam = Camera(site)
    incident = cam.enter(4, [(face_of(0, 0.4), 70), (face_of(0, 0.5), 65)])
    note = identity(site, incident)
    assert note["status"] == "identified" and note["person_name"] == "Test Person One" and note["person_role"] == "contractor"
    assert note["permission"] == "authorised" and note["policy_exception"] is False
    assert note["has_crop"] and site.get(f"/v1/incidents/{incident}/identity/faces/{cam.event['event_id']}", headers=A).content == b"\xff\xd8probe\xff\xd9"


def test_same_person_in_the_wrong_zone_is_a_policy_exception(site, worker_person) -> None:
    incident = Camera(site, zone=OTHER_ZONE).enter(4, [(face_of(0, 0.4), 70), (face_of(0, 0.4), 70)])
    note = identity(site, incident)
    assert (note["status"], note["permission"], note["policy_exception"]) == ("identified", "wrong_zone", True)


def test_entry_after_expiry_or_revocation_is_a_policy_exception(site, worker_person) -> None:
    import time
    short = register(site, "Test Person Two", "staff")
    assert enrol(site, short, face_of(1)).status_code == 201
    assert permit(site, short, valid=(-60, 0.03)).status_code == 201  # expires in under 2 s
    time.sleep(2.2)
    later = Camera(site).enter(5, [(face_of(1, 0.4), 70)] * 2)
    assert (identity(site, later)["permission"], identity(site, later)["policy_exception"]) == ("expired", True)
    perm = next(p for p in site.get("/v1/people", headers=A).json()["items"] if p["person_id"] == worker_person)["permissions"][0]
    assert site.post(f"/v1/people/{worker_person}/permissions/{perm['permission_id']}/revoke", headers=A).status_code == 200
    after = Camera(site).enter(6, [(face_of(0, 0.4), 70)] * 2)
    note = identity(site, after)
    assert (note["permission"], note["policy_exception"]) == ("revoked", True)


def test_unknown_person_still_alerts_and_is_never_named(site, worker_person, repo) -> None:
    incident = Camera(site).enter(7, [(face_of(9), 80), (face_of(9, 0.1), 80)])
    assert repo.get(incident, None) is None  # stored under the browser owner, not the legacy worker
    note = identity(site, incident)
    assert (note["status"], note["reason"], note["person_name"], note["policy_exception"]) == ("unknown", "no_match", None, False)
    assert site.get("/v1/incidents?limit=5", headers=A).json()["items"][0]["id"] == incident  # the alert is there
    assert site.get(f"/v1/incidents/{incident}/identity/reference", headers=A).status_code == 404  # nobody to compare with


def test_uncertain_match_has_no_name_and_shows_the_candidate_only_in_review(site, worker_person) -> None:
    incident = Camera(site).enter(8, [(face_of(0, 2.0), 80), (face_of(0, 2.0), 80)])  # cos 0.45
    note = identity(site, incident)
    assert (note["status"], note["reason"], note["person_name"], note["person_id"], note["candidate"]) == ("uncertain", "low_score", None, None, None)
    detail = identity(site, incident, detail=True)
    assert detail["candidate"]["display_name"] == "Test Person One" and detail["policy_exception"] is False
    ref = site.get(f"/v1/incidents/{incident}/identity/reference", headers=OPERATOR_A)  # the enrolled photo, to compare
    assert ref.status_code == 200 and ref.headers["content-type"] == "image/jpeg" and "no-store" in ref.headers["cache-control"]

    for verdict in ("different_person", "cannot_tell"):  # the operator says no: the closest person is not shown again
        assert site.post(f"/v1/incidents/{incident}/identity/review", json={"verdict": verdict}, headers=OPERATOR_A).status_code == 200
        detail = identity(site, incident, detail=True)
        assert (detail["status"], detail["reason"], detail["candidate"]) == ("uncertain", "operator_rejected", None)
        assert site.get(f"/v1/incidents/{incident}/identity/reference", headers=OPERATOR_A).status_code == 404


def test_incorrect_match_rejected_by_the_operator_loses_the_name_and_the_flag(site, worker_person) -> None:
    incident = Camera(site, zone=OTHER_ZONE).enter(9, [(face_of(0, 0.4), 70)] * 2)
    assert identity(site, incident)["policy_exception"] is True
    r = site.post(f"/v1/incidents/{incident}/identity/review", json={"verdict": "different_person"}, headers=OPERATOR_A)
    assert r.status_code == 200
    note = identity(site, incident)
    assert (note["status"], note["reason"], note["person_name"], note["policy_exception"]) == ("uncertain", "operator_rejected", None, False)


def test_two_people_together_or_no_face_give_no_evidence(site, worker_person) -> None:
    together = Camera(site).enter(10, outcome="people_overlap")
    assert identity(site, together)[["status", "reason"][0]] == "no_evidence"
    assert identity(site, together)["reason"] == "people_overlap"
    far = Camera(site).enter(11, [(face_of(0), 25)])
    assert (identity(site, far)["status"], identity(site, far)["reason"]) == ("no_evidence", "face_too_small")


def test_conflicting_entries_of_one_incident_are_uncertain(site, worker_person) -> None:
    second = register(site, "Test Person Two", "staff")
    assert enrol(site, second, face_of(1)).status_code == 201
    cam = Camera(site)
    incident = cam.enter(12, [(face_of(0, 0.3), 80)] * 2)
    again = make_event(camera_id=CAM, zone_id=ZONE, track_id=12, occurred_at=iso(now()), evidence=None, idempotency_key=cam.event["idempotency_key"])
    del again["evidence"]
    assert site.post("/v1/events", json=again, headers=WORKER_A).status_code in (200, 201)
    assert cam.report(again, [(face_of(1, 0.3), 80)] * 2).status_code == 204
    note = identity(site, incident)
    assert (note["status"], note["reason"], note["person_name"]) == ("uncertain", "conflicting_entries", None)


def test_reports_are_idempotent_and_checked(site, worker_person) -> None:
    cam = Camera(site)
    incident = cam.enter(13, [(face_of(9), 80)] * 2)
    assert cam.report(cam.event, [(face_of(0, 0.3), 80)] * 2).status_code == 204  # a retry cannot change the decision
    assert identity(site, incident)["status"] == "unknown"
    bad = dict(cam.event, zone_id=OTHER_ZONE)
    assert cam.report(bad, [(face_of(0), 80)]).status_code == 422
    old = Camera(site).enter(14, [(face_of(0, 0.3), 80)] * 2, model="some-other-model")
    assert identity(site, old)["reason"] == "model_mismatch"
    assert site.post(f"/v1/worker/cameras/{CAM}/identity", json={}, headers={"X-Worker-Key": "@session:a"}).status_code == 422


def test_identity_needs_a_session_worker(site) -> None:
    from .conftest import LEGACY_WORKER
    r = site.post(f"/v1/worker/cameras/{CAM}/identity", headers=LEGACY_WORKER, json={
        "event_id": str(uuid.uuid4()), "idempotency_key": f"{CAM}:{ZONE}:s1:1:restricted_zone_entry", "zone_id": ZONE, "session": "s1",
        "track_id": 1, "occurred_at": iso(now()), "outcome": "no_face", "model": FACE_MODEL})
    assert r.status_code == 403


def test_deleting_a_person_erases_them_and_keeps_the_incident_record(site, worker_person, app) -> None:
    incident = Camera(site, zone=OTHER_ZONE).enter(15, [(face_of(0, 0.4), 70)] * 2)
    r = site.delete(f"/v1/people/{worker_person}", headers=A)
    assert r.status_code == 200 and r.json()["display_name"] is None and r.json()["faces"] == [] and r.json()["status"] == "deleted"
    note = identity(site, incident)
    assert (note["status"], note["reason"], note["person_name"], note["policy_exception"]) == ("identified", "person_deleted", None, True)
    docs = app.dependency_overrides[get_document_store]()._docs
    where = [kind for (_, kind), d in docs.items() if "Test Person One" in str(d)]
    assert where == [], where
    assert all(not d for (_, kind), d in docs.items() if kind in ("people_faces", "permissions"))
    assert enrol(site, worker_person, face_of(0)).status_code == 409
    # the same face now matches nobody
    assert identity(site, Camera(site).enter(16, [(face_of(0, 0.4), 70)] * 2))["status"] == "unknown"


def test_another_browser_sees_nothing(site, worker_person) -> None:
    cam = Camera(site)
    incident = cam.enter(17, [(face_of(0, 0.4), 70)] * 2)
    assert site.get("/v1/people", headers=B).json()["items"] == []
    assert site.get(f"/v1/identity?ids={incident}", headers=B).json()["items"] == []
    assert site.get(f"/v1/incidents/{incident}/identity", headers=B).status_code == 404
    assert site.get(f"/v1/incidents/{incident}/identity/faces/{cam.event['event_id']}", headers=B).status_code == 404
    assert site.delete(f"/v1/people/{worker_person}", headers=B).status_code == 404
    assert site.post(f"/v1/incidents/{incident}/identity/review", json={"verdict": "same_person"}, headers=B).status_code == 404
    assert site.get("/v1/people/audit", headers=B).json()["items"] == []


def test_changes_are_logged_without_names(site, worker_person) -> None:
    actions = [e["action"] for e in site.get("/v1/people/audit", headers=A).json()["items"]]
    assert {"site_time_zone_set", "person_registered", "face_enrolled", "permission_given"} <= set(actions)
    assert "Test Person One" not in json.dumps(site.get("/v1/people/audit", headers=A).json())
    assert site.get("/v1/people/audit", headers=OPERATOR_A).status_code == 403


# ---------------------------------------------------------------- the retired QR pilot's records
def test_legacy_qr_records_are_kept_and_never_shown_as_identity(site, app) -> None:
    store = app.dependency_overrides[get_document_store]()
    cam = Camera(site)
    incident = cam.enter(18, report=False)
    t = now()
    owner = next(iter({k[0] for k in store._docs})) if store._docs else None
    assert owner is not None
    store.create(owner, "people", "per_" + "a" * 24, {"person_id": "per_" + "a" * 24, "display_name": "Legacy Person", "status": "active",
                                                      "consent_notice_version": "2026-12-24", "consent_given_at": t, "created_at": t, "card_issued_at": t})
    store.create(owner, "permissions", "prm_" + "a" * 24, {"permission_id": "prm_" + "a" * 24, "person_id": "per_" + "a" * 24, "camera_id": CAM,
                                                           "zone_id": ZONE, "valid_from": t - timedelta(hours=1), "valid_to": t + timedelta(hours=1), "created_at": t - timedelta(hours=2)})
    store.create(owner, "incident_identity", incident, {"incident_id": incident, "entries": {"e1": {"status": "valid_permission"}}, "review": None})
    legacy = next(p for p in site.get("/v1/people", headers=A).json()["items"] if p["person_id"] == "per_" + "a" * 24)
    assert (legacy["role"], legacy["legacy"], legacy["legacy_card"], legacy["display_name"]) == (None, True, True, None)  # the old name is not shown
    assert "Legacy Person" not in site.get("/v1/people", headers=A).text
    assert legacy["permissions"][0]["legacy"] is True and legacy["permissions"][0]["days"] == [0, 1, 2, 3, 4, 5, 6]
    assert enrol(site, legacy["person_id"], face_of(3)).json()["error"]["code"] == "legacy_record"  # cannot be turned into a face record
    assert site.post(f"/v1/people/{legacy['person_id']}/consent", json={}, headers=A).status_code in (404, 405)
    note = identity(site, incident)
    assert (note["evidence"], note["status"], note["person_name"]) == ("legacy_qr", "no_evidence", None)
    assert store.get(owner, "cards", "anything") is None and store.get(owner, "incident_identity", incident) is not None


def test_the_worker_looks_for_faces_only_when_someone_is_enrolled(site) -> None:
    def setting():
        return site.get(f"/v1/worker/cameras/{CAM}/identity", headers=WORKER_A).json()
    assert setting() == {"camera_id": CAM, "enabled": False, "model": FACE_MODEL}
    person = register(site)
    assert setting()["enabled"] is False
    assert enrol(site, person, face_of(0)).status_code == 201
    assert setting()["enabled"] is True
    site.delete(f"/v1/people/{person}", headers=A)
    assert setting()["enabled"] is False


def test_test_only_mode_accepts_only_authorised_test_identities(site) -> None:
    body = {"display_name": "Real Person", "role": "staff", "adult": True, "consent": True, "notice_version": NOTICE_VERSION}
    r = site.post("/v1/people", json=body, headers=A)
    assert (r.status_code, r.json()["error"]["code"]) == (422, "test_identities_only")
    person = register(site)
    assert next(p for p in site.get("/v1/people", headers=A).json()["items"] if p["person_id"] == person)["test_identity"] is True
    s = site.get("/v1/people/site", headers=A).json()
    assert (s["test_identities_only"], s["face_matching"]) == (True, True)
