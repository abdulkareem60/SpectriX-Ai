"""Face evidence for an entry: only the entering person's own face, best samples, the right outcome when there is none,
and the switch that keeps the worker from looking at faces when nobody is enrolled. Uses fake models; the real models
are measured on video in docs/requirements.md §9."""

import json
from datetime import UTC, datetime, timedelta

import httpx
import numpy as np

from nigah_worker.detection import TrackedPerson
from nigah_worker.faces import FACE_MODEL, Face, FaceEvidence, FaceEvidenceService, head_region
from nigah_worker.rules import ZoneEntry

T0 = datetime(2026, 12, 27, 9, 0, tzinfo=UTC)
IMG = np.zeros((720, 1280, 3), np.uint8)


class FakeModels:
    """Faces are listed per frame number as (x, y, w) in frame pixels; the embedding is [w, x, ...]."""

    def __init__(self, faces_by_frame: dict[int, list[tuple[float, float, float]]]) -> None:
        self.faces, self.frame, self.looks = faces_by_frame, 0, 0

    def detect(self, image, region):
        self.looks += 1
        return [Face(x, y, w, w, 0.9, np.zeros(15)) for x, y, w in self.faces.get(self.frame, [])
                if region[0] <= x and x + w <= region[2] + 1 and region[1] <= y <= region[3]]

    def embed(self, image, face):
        return [float(face.w), float(face.x)] + [0.0] * 126, b"\xff\xd8crop\xff\xd9"


def entry(track: int, at: datetime = T0) -> tuple[ZoneEntry, dict]:
    ev = {"event_id": f"00000000-0000-4000-8000-{track:012d}", "idempotency_key": f"cam:z:s:{track}:restricted_zone_entry", "occurred_at": at.isoformat()}
    return ZoneEntry("z", track, at, 0.9, 1), ev


def run(models, frames: list[list[TrackedPerson]], entry_at: int = 0, fps: float = 10.0, track: int = 1, session: str = "s"):
    sent: list[dict] = []
    fe = FaceEvidence(sent.append, models)
    for i, people in enumerate(frames):
        models.frame = i
        fe.observe(IMG, people, T0 + timedelta(seconds=i / fps), 1280, 720, session, [entry(track)] if i == entry_at else [])
    return sent


def person(track: int, x: float = 400) -> TrackedPerson:
    return TrackedPerson(track, (x, 100, x + 200, 600), 0.9)  # head area: y 75..325


def test_the_entering_persons_face_is_sent_best_first_and_early() -> None:
    faces = {i: [(450, 120, 40 + i * 10)] for i in range(10)}  # the face grows as they come closer
    sent = run(FakeModels(faces), [[person(1)]] * 10)
    assert len(sent) == 1
    body = sent[0]
    assert body["outcome"] == "faces" and body["model"] == FACE_MODEL and body["track_id"] == 1
    assert [f["width_px"] for f in body["faces"]] == [100, 80, 60]  # looks every 0.2 s; stopped at three good samples
    assert body["crop_jpeg_b64"] and len(body["faces"][0]["embedding"]) == 128


def test_a_face_that_could_be_someone_elses_is_not_used() -> None:
    faces = {i: [(520, 120, 60)] for i in range(50)}
    other = TrackedPerson(2, (500, 90, 700, 600), 0.9)  # stands right beside: the face centre is in both boxes
    sent = run(FakeModels(faces), [[person(1), other]] * 50)
    assert sent[0]["outcome"] == "people_overlap" and sent[0]["faces"] == [] and sent[0]["crop_jpeg_b64"] is None


def test_a_face_outside_the_person_is_ignored_and_no_face_is_reported() -> None:
    sent = run(FakeModels({i: [(900, 120, 60)] for i in range(50)}), [[person(1)]] * 50)
    assert sent[0]["outcome"] == "no_face"


def test_two_faces_in_one_head_area_are_not_guessed() -> None:
    sent = run(FakeModels({i: [(420, 120, 60), (500, 130, 60)] for i in range(50)}), [[person(1)]] * 50)
    assert sent[0]["outcome"] == "people_overlap"


def test_the_window_ends_after_four_seconds_with_what_was_seen() -> None:
    faces = {4: [(450, 120, 30)]}  # one small face only, on a frame that is looked at
    sent = run(FakeModels(faces), [[person(1)]] * 60)
    assert len(sent) == 1 and [f["width_px"] for f in sent[0]["faces"]] == [30]


def test_a_lost_track_reports_what_it_has() -> None:
    frames = [[person(1)]] * 3 + [[]] * 20
    sent = run(FakeModels({2: [(450, 120, 50)]}), frames)
    assert sent[0]["outcome"] == "faces" and len(sent[0]["faces"]) == 1
    assert run(FakeModels({}), frames)[0]["outcome"] == "no_face"


def test_a_new_session_finishes_what_was_pending() -> None:
    sent: list[dict] = []
    fe = FaceEvidence(sent.append, FakeModels({}))
    fe.observe(IMG, [person(1)], T0, 1280, 720, "s1", [entry(1)])
    fe.observe(IMG, [person(1)], T0 + timedelta(seconds=0.1), 1280, 720, "s2", [])
    assert len(sent) == 1 and sent[0]["session"] == "s1"


def test_the_looks_are_spaced_not_every_frame() -> None:
    models = FakeModels({})
    run(models, [[person(1)]] * 30, fps=30)  # one second at 30 fps
    assert 5 <= models.looks <= 6


def test_head_region_is_the_top_of_the_box() -> None:
    assert head_region((100, 100, 300, 500)) == (80.0, 80.0, 320.0, 280.0)


def test_service_looks_only_when_the_api_says_so() -> None:
    state = {"enabled": False}
    posted: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, json={"camera_id": "cam", "enabled": state["enabled"], "model": FACE_MODEL})
        posted.append(json.loads(request.content))
        return httpx.Response(204)

    models = FakeModels({0: [(450, 120, 60)]})
    svc = FaceEvidenceService("http://api", "k", "cam", "unused", transport=httpx.MockTransport(handler), models=models)
    svc.refresh()
    svc.observe(IMG, [person(1)], T0, 1280, 720, "s", [entry(1)])
    assert models.looks == 0 and svc.status()["on"] is False
    state["enabled"] = True
    svc.refresh()
    svc.observe(IMG, [person(1)], T0, 1280, 720, "s", [entry(1)])
    svc.observe(IMG, [person(1)], T0 + timedelta(seconds=0.1), 1280, 720, "s", [])  # positions only: no copy yet
    svc.observe(IMG, [], T0 + timedelta(seconds=2), 1280, 720, "s", [])
    items = [svc._frames.get_nowait() for _ in range(3)]
    assert [i[0] is not None for i in items] == [True, False, True]
    for item in items:  # what the face thread does
        svc.evidence.observe(*item)
    assert models.looks == 1
    svc.send_one(svc._queue.get_nowait())
    assert posted and posted[0]["outcome"] == "faces" and svc.sent == 1
    svc.close()



def test_crop_coordinates_map_back_to_the_frame() -> None:
    """detect() works on an enlarged crop; positions must come back in frame pixels and sizes must not be shifted."""
    import nigah_worker.faces as F

    class Det:
        def setInputSize(self, size): self.size = size
        def detect(self, img):  # a 40 px face at (20, 10) in the 2x crop, with landmarks
            row = np.array([20, 10, 40, 40, 30, 20, 50, 20, 40, 30, 32, 40, 48, 40, 0.95], dtype=np.float32)
            return 1, row.reshape(1, -1)

    m = F.FaceModels.__new__(F.FaceModels)
    m._det, m._rec = Det(), object()
    face = m.detect(IMG, (100, 200, 180, 260))[0]  # 80 x 60 region: enlarged 2x
    assert (face.x, face.y, face.w, face.h) == (110.0, 205.0, 20.0, 20.0)
    assert list(face.raw[4:6]) == [115.0, 210.0]
