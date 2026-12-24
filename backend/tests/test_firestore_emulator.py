"""Same core flows against the Firestore emulator. Skipped unless FIRESTORE_EMULATOR_HOST is set.

Run: firebase emulators:exec --only firestore "python -m pytest -m emulator" (from the repo root, see README).
"""

import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app.schemas.events import VisionEventV1
from app.schemas.incidents import IncidentFilters
from app.services.incidents import IncidentService

from .conftest import make_event

pytestmark = [
    pytest.mark.emulator,
    pytest.mark.skipif(not os.environ.get("FIRESTORE_EMULATOR_HOST"), reason="Firestore emulator not running"),
]


@pytest.fixture
def service() -> IncidentService:
    from app.repositories.firestore import FirestoreIncidentRepository, make_client

    # A unique project ID isolates each run's data inside the emulator.
    client = make_client(f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}")
    return IncidentService(FirestoreIncidentRepository(client))


def _event(**kw) -> VisionEventV1:
    return VisionEventV1.model_validate(make_event(**kw))


OWNER, OTHER = "own_browser_a", "own_browser_b"


def test_firestore_create_duplicate_merge(service: IncidentService) -> None:
    ev = _event()
    assert service.ingest(ev, OWNER, "s1").outcome == "created"
    assert service.ingest(ev, OWNER, "s1").outcome == "duplicate"
    merged = service.ingest(_event(detection_score=0.95), OWNER, "s1")
    assert merged.outcome == "merged"
    inc = service.get(merged.incident_id, OWNER)
    assert inc.event_count == 2 and inc.detection_score == 0.95
    assert inc.evidence[0].uri.startswith("evidence/")


def test_firestore_list_filter_paginate_and_acknowledge(service: IncidentService) -> None:
    ids = []
    for i in range(3):
        ids.append(service.ingest(_event(track_id=i, idempotency_key=f"cam-stockroom-01:zone-high-bay:s9:{i}:restricted_zone_entry",
                                         occurred_at=f"2026-11-07T14:20:0{i}+05:00"), OWNER, "s1").incident_id)
    page1 = service.list(OWNER, IncidentFilters(), 2, None)
    page2 = service.list(OWNER, IncidentFilters(), 2, page1.next_cursor)
    assert [i.id for i in page1.items + page2.items] == list(reversed(ids))
    assert page2.next_cursor is None

    acked = service.acknowledge(ids[0], OWNER, "op-1", "on it")
    assert acked.status == "acknowledged" and acked.acknowledged_by == "op-1"
    assert service.acknowledge(ids[0], OWNER, "op-2", "again").acknowledged_by == "op-1"
    assert [i.id for i in service.list(OWNER, IncidentFilters(status="acknowledged"), 10, None).items] == [ids[0]]
    assert len(service.list(OWNER, IncidentFilters(status="new", camera_id="cam-stockroom-01"), 10, None).items) == 2


def test_firestore_incidents_are_private_to_their_owner(service: IncidentService) -> None:
    from app.errors import ApiError

    mine = [service.ingest(_event(track_id=i, idempotency_key=f"cam-1:z:s1:{i}:restricted_zone_entry"), OWNER, "s1").incident_id for i in range(3)]
    legacy = service.ingest(_event(idempotency_key="cam-1:z:laptop:1:restricted_zone_entry")).incident_id  # laptop worker: no owner
    assert service.list(OTHER, IncidentFilters(), 10, None).items == []
    assert sorted(i.id for i in service.list(OWNER, IncidentFilters(), 10, None).items) == sorted(mine)
    for owner in (OTHER, OWNER):
        with pytest.raises(ApiError) as e:
            service.get(legacy, owner)
        assert e.value.status_code == 404
    with pytest.raises(ApiError) as e:
        service.get(mine[0], OTHER)
    assert e.value.status_code == 404
    with pytest.raises(ApiError) as e:
        service.acknowledge(mine[0], OTHER, "op-x", None)
    assert e.value.status_code == 404
    assert service.get(mine[0], OWNER).status == "new"
    cursor = service.list(OWNER, IncidentFilters(), 1, None).next_cursor
    with pytest.raises(ApiError) as e:  # another owner cannot page with it
        service.list(OTHER, IncidentFilters(), 1, cursor)
    assert e.value.status_code == 400


# ---------------------------------------------------------------- zones
@pytest.fixture
def zones():
    from app.repositories.firestore import FirestoreZoneRepository, make_client
    from app.services.zones import ZoneService

    client = make_client(f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}")
    return ZoneService(FirestoreZoneRepository(client)), FirestoreZoneRepository(client), client


def _zone(**changes):
    from app.schemas.zones import ZoneV1

    from .conftest import load_example

    z = load_example("zone.v1.json")
    z.update(changes)
    return ZoneV1.model_validate(z)


def test_firestore_zone_save_read_update_and_history(zones) -> None:
    service, repo, client = zones
    v1 = _zone()
    assert service.save(None, "cam-demo-plaza", "zone-south-lawn", v1, "sup-1") == "created"
    assert service.get(None, "cam-demo-plaza", "zone-south-lawn") == v1  # same points, same order

    v2 = _zone(version=2, points=[{"x": 0.0, "y": 0.6}, {"x": 0.5, "y": 0.7}, {"x": 0.6, "y": 1.0}, {"x": 0.0, "y": 1.0}])
    assert service.save(None, "cam-demo-plaza", "zone-south-lawn", v2, "sup-2") == "updated"
    assert service.get(None, "cam-demo-plaza", "zone-south-lawn") == v2
    assert repo.get_version(None, "cam-demo-plaza", "zone-south-lawn", 1) == v1
    assert repo.get_version(None, "cam-demo-plaza", "zone-south-lawn", 2) == v2

    # the documents are where the design says, with who saved them and when
    zref = client.collection("cameras").document("cam-demo-plaza").collection("zones").document("zone-south-lawn")
    cur = zref.get().to_dict()
    assert cur["version"] == 2 and cur["saved_by"] == "sup-2" and cur["saved_at"].tzinfo is not None
    assert sorted(d.id for d in zref.collection("versions").stream()) == ["1", "2"]


def test_firestore_zone_rejects_stale_version_and_changes_nothing(zones) -> None:
    from app.errors import ApiError

    service, repo, _ = zones
    service.save(None, "cam-demo-plaza", "zone-south-lawn", _zone(), "sup-1")
    service.save(None, "cam-demo-plaza", "zone-south-lawn", _zone(version=2, name="Edit by A"), "sup-a")
    with pytest.raises(ApiError) as err:  # B edited the old version 1 and also sends version 2
        service.save(None, "cam-demo-plaza", "zone-south-lawn", _zone(version=2, name="Edit by B"), "sup-b")
    assert err.value.status_code == 409 and err.value.details == {"current_version": 2, "expected_version": 3}
    assert service.get(None, "cam-demo-plaza", "zone-south-lawn").name == "Edit by A"
    assert repo.get_version(None, "cam-demo-plaza", "zone-south-lawn", 2).name == "Edit by A"
    with pytest.raises(ApiError):
        service.save(None, "cam-demo-plaza", "zone-new", _zone(zone_id="zone-new", version=2), "sup-1")  # must start at 1
    assert repo.get(None, "cam-demo-plaza", "zone-new") is None


def test_firestore_existing_version_document_is_never_overwritten(zones) -> None:
    from app.errors import ApiError

    service, repo, client = zones
    # simulate a version 1 copy left behind without a current document (e.g. a partially restored backup)
    vref = client.collection("cameras").document("cam-x").collection("zones").document("zone-x").collection("versions").document("1")
    vref.set({"marker": "keep me"})
    with pytest.raises(ApiError) as err:
        service.save(None, "cam-x", "zone-x", _zone(camera_id="cam-x", zone_id="zone-x"), "sup-1")
    assert err.value.status_code == 409
    assert vref.get().to_dict() == {"marker": "keep me"} and repo.get(None, "cam-x", "zone-x") is None


def test_firestore_lists_only_current_zones_of_one_camera(zones) -> None:
    service, repo, _ = zones
    service.save(None, "cam-demo-plaza", "zone-south-lawn", _zone(), "sup-1")
    service.save(None, "cam-demo-plaza", "zone-south-lawn", _zone(version=2, enabled=False), "sup-1")
    service.save(None, "cam-demo-plaza", "zone-a-door", _zone(zone_id="zone-a-door"), "sup-1")
    service.save(None, "cam-other", "zone-south-lawn", _zone(camera_id="cam-other"), "sup-1")
    listed = service.list_for_worker(None, "cam-demo-plaza")
    assert [(z.zone_id, z.version, z.enabled) for z in listed] == [("zone-a-door", 1, True), ("zone-south-lawn", 2, False)]
    assert service.list_for_worker(None, "cam-none") == []


def test_firestore_owner_zones_are_separate_from_the_laptop_zones(zones) -> None:
    service, repo, client = zones
    service.save(OWNER, "cam-demo-plaza", "zone-south-lawn", _zone(), "sup-1")
    assert service.list_for_worker(None, "cam-demo-plaza") == []
    assert service.list_for_worker(OTHER, "cam-demo-plaza") == []
    assert [z.zone_id for z in service.list_for_worker(OWNER, "cam-demo-plaza")] == ["zone-south-lawn"]
    ref = client.collection("browser_owners").document(OWNER).collection("cameras").document("cam-demo-plaza").collection("zones").document("zone-south-lawn")
    assert ref.get().exists


def test_firestore_evidence_keeps_its_owner() -> None:
    from datetime import UTC, datetime

    from app.repositories.base import StoredEvidence
    from app.repositories.firestore import FirestoreEvidenceRepository, make_client
    from app.services.evidence import EvidenceService

    repo = FirestoreEvidenceRepository(make_client(f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}"))
    event_id = str(uuid.uuid4())
    jpeg = b"\xff\xd8\xff\xe0" + b"\x80" * 50 + b"\xff\xd9"
    assert repo.put("cam-1", event_id, StoredEvidence("cam-1", jpeg, None, datetime.now(UTC), OWNER, "s1"))
    assert repo.get("cam-1", event_id).owner_id == OWNER
    service = EvidenceService(repo)
    assert service.get("cam-1", event_id, OWNER).image == jpeg
    from app.errors import ApiError

    with pytest.raises(ApiError):
        service.get("cam-1", event_id, OTHER)


def test_firestore_browser_keys_forget_and_recover() -> None:
    from datetime import UTC, datetime

    from app.browsers import BrowserRecord, recovery_hash
    from app.repositories.firestore import FirestoreBrowserRepository, make_client

    repo = FirestoreBrowserRepository(make_client(f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}"))
    now = datetime.now(UTC)
    key = {"kty": "EC", "crv": "P-256", "x": "x" * 43, "y": "y" * 43}
    repo.create(BrowserRecord("b1", OWNER, key, now), recovery_hash("CODE-ONE"))
    assert repo.get("b1").owner_id == OWNER and repo.owner_for_recovery(recovery_hash("CODE-ONE")) == OWNER
    revoked = repo.move_owner(BrowserRecord("b2", OWNER, key, now), recovery_hash("CODE-ONE"), recovery_hash("CODE-TWO"), now)
    assert revoked == ["b1"] and repo.get("b1").revoked_at is not None and repo.get("b2").revoked_at is None
    assert repo.owner_for_recovery(recovery_hash("CODE-ONE")) is None
    with pytest.raises(KeyError):  # a used code cannot move the owner again
        repo.move_owner(BrowserRecord("b3", OWNER, key, now), recovery_hash("CODE-ONE"), recovery_hash("CODE-3"), now)
    repo.revoke("b2", now)
    assert repo.get("b2").revoked_at is not None


def test_firestore_monitoring_sessions_round_trip() -> None:
    from datetime import UTC, datetime, timedelta

    from app.repositories.base import MonitoringSession
    from app.repositories.firestore import FirestoreSessionRepository, make_client

    repo = FirestoreSessionRepository(make_client(f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}"))
    now = datetime.now(UTC)
    repo.create(MonitoringSession("s" * 24, OWNER, "hash", now, now + timedelta(hours=1)))
    assert repo.get("s" * 24).owner_id == OWNER and repo.get("s" * 24).ended_at is None
    repo.end("s" * 24, now)
    repo.end("s" * 24, now + timedelta(minutes=5))  # the first end time is kept
    assert repo.get("s" * 24).ended_at == now


def test_push_subscriptions_round_trip() -> None:
    from datetime import UTC, datetime

    from app.repositories.firestore import FirestorePushRepository, make_client
    from app.schemas.push import StoredSubscription

    repo = FirestorePushRepository(make_client("demo-nigahsense"))
    key = uuid.uuid4().hex
    sub = StoredSubscription(endpoint="https://fcm.googleapis.com/fcm/send/x", p256dh="p", auth="a", uid="op-1", saved_at=datetime.now(UTC))
    repo.save(key, sub)
    assert repo.get(key) == sub
    assert dict(repo.list())[key] == sub
    repo.delete(key)
    repo.delete(key)  # removing it twice is harmless
    assert repo.get(key) is None


# ---------------------------------------------------------------- Registered People and the staging prefix
def _client(prefix: str = "", project: str | None = None):
    from app.repositories.firestore import make_client

    return make_client(project or f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}", prefix)


@pytest.mark.parametrize("prefix", ["", "staging_"])
def test_firestore_documents_round_trip_and_stay_with_their_owner(prefix) -> None:
    from app.repositories.firestore import FirestoreDocumentStore

    store = FirestoreDocumentStore(_client(prefix))
    assert store.create(OWNER, "cards", "c1", {"person_id": "p1", "n": 1}) and not store.create(OWNER, "cards", "c1", {"person_id": "x"})
    store.set(OWNER, "cards", "c2", {"person_id": "p2"})
    assert store.update(OWNER, "cards", "c1", lambda d: {**d, "n": d["n"] + 1})["n"] == 2
    assert store.update(OWNER, "cards", "c3", lambda d: {"new": d is None}) == {"new": True}
    assert store.find(OWNER, "cards", "person_id", "p2") == [{"person_id": "p2"}] and len(store.find(OWNER, "cards")) == 3
    assert set(store.get_many(OWNER, "cards", ["c1", "c2", "missing"])) == {"c1", "c2"}
    assert store.get(OTHER, "cards", "c1") is None and store.find(OTHER, "cards") == []
    store.delete(OWNER, "cards", "c1")
    assert store.get(OWNER, "cards", "c1") is None


def test_firestore_prefix_keeps_two_servers_apart_in_one_project() -> None:
    from app.repositories.firestore import FirestoreIncidentRepository

    project = f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}"
    production, staging = _client(project=project), _client("staging_", project)
    mine = IncidentService(FirestoreIncidentRepository(staging))
    incident = mine.ingest(_event(), OWNER, "s1").incident_id
    mine.ingest(_event(detection_score=0.95), OWNER, "s1")  # events are a subcollection: the prefix is applied once
    assert mine.get(incident, OWNER).event_count == 2
    assert [i.id for i in mine.list(OWNER, IncidentFilters(status="new"), 10, None).items] == [incident]
    assert {c.id for c in production.collections()} == {"staging_incidents"}  # the name the indexes are made for
    assert list(production.collection("incidents").stream()) == []


def test_firestore_two_people_in_the_same_second_are_two_incidents(service: IncidentService) -> None:
    results = [service.ingest(_event(track_id=t, idempotency_key=f"cam-1:z:s1:{t}:restricted_zone_entry"), OWNER, "s1") for t in (1, 2)]
    assert [r.outcome for r in results] == ["created", "created"]
    assert len(service.list(OWNER, IncidentFilters(), 10, None).items) == 2


# ---------------------------------------------------------------- response loop and teams
def test_response_loop_storage() -> None:
    from app.repositories.firestore import FirestoreIncidentRepository, make_client
    from app.schemas.incidents import Location

    repo = FirestoreIncidentRepository(make_client(f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}"))
    escalating = IncidentService(repo, escalate_after=timedelta(seconds=30))
    first = escalating.ingest(_event(), OWNER, "s1").incident_id
    IncidentService(repo).ingest(_event(idempotency_key="cam-1:z:s1:9:restricted_zone_entry"), OWNER, "s1")  # an incident without a deadline
    assert [i.id for i in repo.awaiting_answer()] == [first]
    where = Location(latitude=24.86, longitude=67.01, accuracy_m=9.5, taken_at=datetime.now(UTC))
    repo.update(first, OWNER, lambda i: i.model_copy(update={"location": where}))
    assert repo.get(first, OWNER).location.accuracy_m == 9.5
    answered = escalating.acknowledge(first, OWNER, "op-1", None, "b1", "Gate")
    assert [t.kind for t in repo.get(first, OWNER).timeline] == ["opened", "acknowledged"] and answered.escalate_at is None
    assert repo.awaiting_answer() == []


def test_team_and_session_storage() -> None:
    from app.browsers import BrowserRecord
    from app.repositories.base import MonitoringSession
    from app.repositories.firestore import (
        FirestoreBrowserRepository,
        FirestoreSessionRepository,
        make_client,
    )

    client = make_client(f"demo-nigahsense-test-{uuid.uuid4().hex[:8]}")
    now, key = datetime.now(UTC), {"kty": "EC", "crv": "P-256", "x": "x", "y": "y"}
    repo = FirestoreBrowserRepository(client)
    repo.create(BrowserRecord("t1", "own_team", key, now), "recovery")
    repo.add(BrowserRecord("t2", "own_team", key, now, None, "Guard", "backup"))
    repo.describe("t2", "Chair", "responder")
    assert {(r.browser_id, r.name, r.role) for r in repo.members("own_team")} == {("t1", "Device t1", "responder"), ("t2", "Chair", "responder")}
    repo.save_invite("h1", "own_team", now + timedelta(minutes=10))
    repo.save_invite("h2", "own_team", now - timedelta(seconds=1))
    assert [repo.take_invite(h, now) for h in ("h1", "h1", "h2", "nope")] == ["own_team", None, None, None]

    sessions = FirestoreSessionRepository(client)
    for name, ends in (("a" * 24, 1), ("b" * 24, 1), ("c" * 24, -1)):
        sessions.create(MonitoringSession(name, "own_team", "h", now, now + timedelta(hours=ends)))
    sessions.add_camera("a" * 24, "cam-1")
    sessions.add_camera("a" * 24, "cam-1")
    sessions.end("b" * 24, now)
    assert [(s.session_id, s.cameras) for s in sessions.running(now) if s.owner_id == "own_team"] == [("a" * 24, ("cam-1",))]
