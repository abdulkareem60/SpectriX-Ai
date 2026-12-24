"""Live video link, worker detections, the push stream (Server-Sent Events) and alert evidence."""

import asyncio
import json
import threading
import uuid

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.services.live import QUEUE_SIZE, LiveHub

from .conftest import OPERATOR, WORKER, make_event

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64 + b"\xff\xd9"


def detection_frame(**overrides):
    body = {
        "frame_index": 12,
        "captured_at": "2026-12-11T10:00:00.100Z",
        "analysed_at": "2026-12-11T10:00:00.400Z",
        "width": 640,
        "height": 480,
        "people": [{"track_id": 3, "box": [0.1, 0.2, 0.3, 0.9], "score": 0.82, "in_zone": True}],
    }
    body.update(overrides)
    return body


# ---------------------------------------------------------------- live video link
def test_live_video_url_for_configured_camera(client: TestClient, settings: Settings) -> None:
    settings.camera_live_urls = "cam-phone=http://127.0.0.1:8889/cam-phone/whep"
    r = client.get("/v1/cameras/cam-phone/live", headers=OPERATOR)
    assert r.status_code == 200
    assert r.json() == {"camera_id": "cam-phone", "kind": "webrtc-whep", "url": "http://127.0.0.1:8889/cam-phone/whep"}


def test_live_video_not_configured(client: TestClient) -> None:
    r = client.get("/v1/cameras/cam-01/live", headers=OPERATOR)
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "live_not_configured"


def test_live_video_needs_sign_in(client: TestClient) -> None:
    assert client.get("/v1/cameras/cam-01/live").status_code == 401


@pytest.mark.parametrize("value", ["cam-phone=rtsp://10.0.0.5/x", "cam-phone=http://user:pw@relay/x/whep", "Cam=http://relay/x"])
def test_live_urls_reject_camera_addresses_and_credentials(value: str) -> None:
    with pytest.raises(ValueError):
        Settings(camera_live_urls=value).camera_live_url_map()


# ---------------------------------------------------------------- detections
def test_detections_need_worker_key(client: TestClient) -> None:
    assert client.put("/v1/worker/cameras/cam-01/detections", json=detection_frame()).status_code == 401
    assert client.put("/v1/worker/cameras/cam-01/detections", json=detection_frame(), headers=OPERATOR).status_code == 401


@pytest.mark.parametrize("bad", [
    {"people": [{"track_id": 1, "box": [0.1, 0.2, 1.3, 0.9], "score": 0.5}]},  # outside the frame
    {"people": [{"track_id": -1, "box": [0.1, 0.2, 0.3, 0.9], "score": 0.5}]},
    {"captured_at": "2026-12-11T10:00:00"},  # no offset
    {"surprise": 1},
    {"zones": [{"id": "z", "points": [[0.5, 0.0], [1.4, 0.0], [1.0, 1.0]]}]},  # zone outside the frame
])
def test_detections_validated(client: TestClient, bad: dict) -> None:
    assert client.put("/v1/worker/cameras/cam-01/detections", json=detection_frame(**bad), headers=WORKER).status_code == 422


def test_detections_go_only_to_subscribers_of_that_camera(client: TestClient, hub: LiveHub) -> None:
    zone = {"id": "zone-1", "name": "Store room", "points": [[0.5, 0.0], [1.0, 0.0], [1.0, 1.0]]}

    owner = client.owner.get("a") or client.browser("a") and client.owner["a"]

    async def scenario():
        mine = hub.subscribe(frozenset({"cam-01"}), owner)
        other = hub.subscribe(frozenset({"cam-02"}), owner)
        stranger = hub.subscribe(frozenset({"cam-01"}), "someone-else")
        await asyncio.to_thread(lambda: client.put("/v1/worker/cameras/cam-01/detections", json=detection_frame(zones=[zone]), headers=WORKER))
        kind, data = await asyncio.wait_for(mine.queue.get(), 2)
        assert other.queue.empty() and stranger.queue.empty()
        return kind, json.loads(data)

    kind, data = asyncio.run(scenario())
    assert kind == "detections"
    assert data["camera_id"] == "cam-01" and data["frame_index"] == 12 and data["people"][0]["in_zone"] is True
    assert "server_time" in data and data["zones"] == [zone]


# ---------------------------------------------------------------- incidents are pushed
def test_new_incident_is_pushed_once(client: TestClient, hub: LiveHub) -> None:
    event = make_event()
    client.browser("a")

    async def scenario():
        sub = hub.subscribe(frozenset(), client.owner["a"])
        first = await asyncio.to_thread(lambda: client.post("/v1/events", json=event, headers=WORKER))
        again = await asyncio.to_thread(lambda: client.post("/v1/events", json=event, headers=WORKER))  # retry: duplicate
        kind, data = await asyncio.wait_for(sub.queue.get(), 2)
        return first, again, kind, json.loads(data), sub.queue.qsize()

    first, again, kind, data, left = asyncio.run(scenario())
    assert first.status_code == 201 and again.json()["outcome"] == "duplicate"
    assert kind == "incident" and data["outcome"] == "created"
    assert data["incident"]["id"] == first.json()["incident_id"]
    assert left == 0  # the duplicate retry is not pushed again


def test_slow_subscriber_drops_oldest() -> None:
    async def scenario():
        hub = LiveHub()
        sub = hub.subscribe(frozenset({"cam-01"}), "o")
        for i in range(QUEUE_SIZE + 5):
            hub.publish("detections", {"frame_index": i}, "cam-01", "o")
        await asyncio.sleep(0.05)
        _, first = sub.queue.get_nowait()
        return sub.dropped, json.loads(first)["frame_index"]

    dropped, first_index = asyncio.run(scenario())
    assert dropped == 5 and first_index == 5


def test_subscriber_limit() -> None:
    async def scenario():
        hub = LiveHub(max_subscribers=1)
        hub.subscribe(frozenset(), "o")
        hub.subscribe(frozenset(), "o")

    with pytest.raises(Exception) as e:
        asyncio.run(scenario())
    assert getattr(e.value, "status_code", None) == 429


def test_stream_needs_sign_in(client: TestClient) -> None:
    assert client.get("/v1/stream").status_code == 401
    assert client.get("/v1/stream", headers={"Authorization": "Bearer viewer-token"}).status_code == 403


def test_stream_rejects_bad_camera_list(client: TestClient) -> None:
    assert client.get("/v1/stream?cameras=CAM 1", headers=OPERATOR).status_code == 422


def test_stream_delivers_incident_and_detections(client, hub: LiveHub) -> None:
    """End to end over HTTP: open the stream, then the worker sends a detection frame and an event."""
    reader = worker = client
    client.ingest_token("a")
    got: list[tuple[str, dict]] = []
    with reader.stream("GET", "/v1/stream?cameras=cam-01", headers=OPERATOR) as r:
        assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
        lines = r.iter_lines()
        kind = None
        sent = False
        for line in lines:
            if line.startswith("event: "):
                kind = line[7:]
            elif line.startswith("data: "):
                got.append((kind, json.loads(line[6:])))
                if kind == "hello" and not sent:
                    sent = True

                    def send():
                        worker.put("/v1/worker/cameras/cam-01/detections", json=detection_frame(), headers=WORKER)
                        worker.post("/v1/events", json=make_event(camera_id="cam-01"), headers=WORKER)

                    threading.Thread(target=send).start()
                if kind == "incident":
                    break
    kinds = [k for k, _ in got]
    assert kinds[0] == "hello" and "detections" in kinds and kinds[-1] == "incident"


# ---------------------------------------------------------------- evidence
def evidence_path(camera_id: str = "cam-01", event_id: str | None = None) -> tuple[str, str]:
    event_id = event_id or str(uuid.uuid4())
    return event_id, f"{camera_id}/{event_id}.jpg"


def test_evidence_upload_and_read(client: TestClient) -> None:
    event_id, path = evidence_path()
    r = client.put(f"/v1/worker/evidence/{path}", content=JPEG,
                   headers={**WORKER, "Content-Type": "image/jpeg", "X-Captured-At": "2026-12-11T10:00:00.100Z"})
    assert r.status_code == 201
    got = client.get(f"/v1/evidence/{path}", headers=OPERATOR)
    assert got.status_code == 200 and got.content == JPEG and got.headers["content-type"] == "image/jpeg"
    assert got.headers["x-captured-at"].startswith("2026-12-11T10:00:00.1")


def test_evidence_is_write_once(client: TestClient) -> None:
    _, path = evidence_path()
    other = b"\xff\xd8\xff\xe0" + b"\x01" * 10 + b"\xff\xd9"
    assert client.put(f"/v1/worker/evidence/{path}", content=JPEG, headers={**WORKER, "Content-Type": "image/jpeg"}).status_code == 201
    assert client.put(f"/v1/worker/evidence/{path}", content=other, headers={**WORKER, "Content-Type": "image/jpeg"}).status_code == 200
    assert client.get(f"/v1/evidence/{path}", headers=OPERATOR).content == JPEG


def test_evidence_access_rules(client: TestClient) -> None:
    _, path = evidence_path()
    assert client.put(f"/v1/worker/evidence/{path}", content=JPEG, headers={"Content-Type": "image/jpeg"}).status_code == 401
    assert client.put(f"/v1/worker/evidence/{path}", content=JPEG, headers=WORKER).status_code == 415
    assert client.put(f"/v1/worker/evidence/{path}", content=b"not a jpeg", headers={**WORKER, "Content-Type": "image/jpeg"}).status_code == 422
    assert client.get(f"/v1/evidence/{path}").status_code == 401
    assert client.get(f"/v1/evidence/{path}", headers=OPERATOR).status_code == 404  # not uploaded
    assert client.get("/v1/evidence/cam-01/..%2Fx.jpg", headers=OPERATOR).status_code in (404, 422)


def test_event_with_evidence_reference(client: TestClient) -> None:
    event_id, path = evidence_path()
    event = make_event(event_id=event_id, camera_id="cam-01",
                       evidence={"kind": "snapshot", "uri": f"evidence/{path}", "captured_at": "2026-12-11T10:00:00.100Z"})
    r = client.post("/v1/events", json=event, headers=WORKER)
    assert r.status_code == 201
    inc = client.get(f"/v1/incidents/{r.json()['incident_id']}", headers=OPERATOR).json()
    assert inc["evidence"][0]["uri"] == f"evidence/{path}"
