"""Possible-weapon events (contract v2) on POST /v1/events: validation, dedup, privacy, review. Zone entries unchanged."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest

from .conftest import OPERATOR, WORKER, load_example, make_event
from .test_push_api import PHONE, sender, subscribe  # noqa: F401 - `sender` is a fixture

OTHER = {"Authorization": "Bearer operator-token", "X-Test-Browser": "b"}


def weapon_event(**overrides: Any) -> dict[str, Any]:
    event = load_example("vision-event.v2.weapon-detected.json")
    event["event_id"] = str(uuid.uuid4())
    event["occurred_at"] = datetime.now(UTC).isoformat()
    event.update(overrides)
    return event


def test_a_weapon_event_becomes_an_incident_with_its_class_and_no_zone(client) -> None:
    ev = weapon_event(evidence={"kind": "snapshot", "uri": f"evidence/cam-demo/{uuid.uuid4()}.jpg"})
    r = client.post("/v1/events", json=ev, headers=WORKER)
    assert r.status_code == 201, r.text
    inc = client.get(f"/v1/incidents/{r.json()['incident_id']}", headers=OPERATOR).json()
    assert inc["event_type"] == "weapon_detected" and inc["weapon_class"] == "knife"
    assert inc["zone_id"] is None and inc["track_id"] is None
    assert inc["review_outcome"] == "unreviewed" and inc["status"] == "new"
    assert [e["kind"] for e in inc["evidence"]] == ["snapshot"]
    listed = client.get("/v1/incidents", params={"event_type": "weapon_detected"}, headers=OPERATOR).json()["items"]
    assert [i["id"] for i in listed] == [inc["id"]]


def test_more_sightings_of_one_occurrence_merge_and_a_new_occurrence_is_a_new_incident(client) -> None:
    first = client.post("/v1/events", json=weapon_event(detection_score=0.5), headers=WORKER).json()
    again = client.post("/v1/events", json=weapon_event(detection_score=0.8), headers=WORKER)
    assert again.status_code == 200 and again.json()["outcome"] == "merged" and again.json()["incident_id"] == first["incident_id"]
    inc = client.get(f"/v1/incidents/{first['incident_id']}", headers=OPERATOR).json()
    assert inc["event_count"] == 2 and inc["detection_score"] == 0.8
    other = client.post("/v1/events", json=weapon_event(idempotency_key="cam-demo:session-001:weapon:occurrence-2"), headers=WORKER).json()
    assert other["outcome"] == "created" and other["incident_id"] != first["incident_id"]


def test_a_retried_event_is_a_duplicate(client) -> None:
    ev = weapon_event()
    assert client.post("/v1/events", json=ev, headers=WORKER).status_code == 201
    r = client.post("/v1/events", json=ev, headers=WORKER)
    assert r.status_code == 200 and r.json()["outcome"] == "duplicate"


def test_one_key_cannot_change_weapon_class(client) -> None:
    assert client.post("/v1/events", json=weapon_event(), headers=WORKER).status_code == 201
    r = client.post("/v1/events", json=weapon_event(weapon_class="gun"), headers=WORKER)
    assert r.status_code == 409 and r.json()["error"]["code"] == "idempotency_key_conflict"


@pytest.mark.parametrize("change", [
    {"weapon_class": "grenade"},            # the model's other classes are not alerted on
    {"zone_id": "zone-a"},                  # v2 has no zone
    {"schema_version": "1.0"},              # a v1 event must have a zone and a track
    {"detection_score": 1.5},
    {"camera_id": "Bad Camera"},
    {"evidence": {"kind": "snapshot", "uri": "evidence/../secret.jpg"}},
])
def test_malformed_weapon_events_are_refused(client, change) -> None:
    r = client.post("/v1/events", json=weapon_event(**change), headers=WORKER)
    assert r.status_code == 422, r.text


def test_v1_no_longer_takes_weapon_events(client) -> None:
    r = client.post("/v1/events", json=make_event(event_type="weapon_detected"), headers=WORKER)
    assert r.status_code == 422


def test_weapon_events_need_a_worker_credential(client) -> None:
    assert client.post("/v1/events", json=weapon_event()).status_code == 401
    assert client.post("/v1/events", json=weapon_event(), headers={"X-Worker-Key": "wrong"}).status_code == 401


def test_only_the_browser_that_monitored_sees_or_reviews_a_weapon_incident(client) -> None:
    incident_id = client.post("/v1/events", json=weapon_event(), headers=WORKER).json()["incident_id"]
    assert client.get(f"/v1/incidents/{incident_id}", headers=OTHER).status_code == 404
    assert client.get("/v1/incidents", headers=OTHER).json()["items"] == []
    assert client.post(f"/v1/incidents/{incident_id}/review", json={"outcome": "false_alert"}, headers=OTHER).status_code == 404
    # The same key from another browser's session is that browser's own incident.
    theirs = client.post("/v1/events", json=weapon_event(), headers={"X-Worker-Key": "@session:b"}).json()["incident_id"]
    assert theirs != incident_id


def test_review_records_the_answer_and_changes_nothing_else(client) -> None:
    incident_id = client.post("/v1/events", json=weapon_event(), headers=WORKER).json()["incident_id"]
    r = client.post(f"/v1/incidents/{incident_id}/review", json={"outcome": "false_alert"}, headers=OPERATOR)
    assert r.status_code == 200, r.text
    inc = r.json()
    assert inc["review_outcome"] == "false_alert" and inc["reviewed_by"] and inc["reviewed_at"]
    assert inc["status"] == "new"  # not acknowledged, not closed
    undone = client.post(f"/v1/incidents/{incident_id}/review", json={"outcome": "unreviewed"}, headers=OPERATOR).json()
    assert undone["review_outcome"] == "unreviewed" and undone["reviewed_by"] is None
    assert client.post(f"/v1/incidents/{incident_id}/review", json={"outcome": "certain"}, headers=OPERATOR).status_code == 422
    assert client.post("/v1/incidents/inc_bad/review", json={"outcome": "confirmed"}, headers=OPERATOR).status_code == 404


def test_zone_entries_still_work_and_keep_zone_and_track(client) -> None:
    r = client.post("/v1/events", json=make_event(), headers=WORKER)
    assert r.status_code == 201, r.text
    inc = client.get(f"/v1/incidents/{r.json()['incident_id']}", headers=OPERATOR).json()
    assert inc["event_type"] == "restricted_zone_entry" and inc["zone_id"] and inc["track_id"] is not None
    assert inc["weapon_class"] is None


def test_a_possible_weapon_notifies_once_with_its_class_and_no_zone(client, sender) -> None:
    subscribe(client)
    ev = weapon_event()
    incident_id = client.post("/v1/events", json=ev, headers=WORKER).json()["incident_id"]
    client.post("/v1/events", json=weapon_event(), headers=WORKER)  # the same occurrence seen again: merged, no new push
    assert [e for e, _ in sender.sent] == [PHONE]
    message = sender.sent[0][1]
    assert message["id"] == incident_id and message["event_type"] == "weapon_detected" and message["weapon_class"] == "knife"
    assert message["zone_id"] is None
    assert set(message) == {"kind", "id", "event_type", "camera_id", "zone_id", "weapon_class", "occurred_at"}
