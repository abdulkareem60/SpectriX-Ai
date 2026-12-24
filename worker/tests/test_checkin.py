"""Linking a printed QR card to one tracked person, with real QR pictures and the real zone rule and pipeline."""

import threading
from datetime import UTC, datetime, timedelta

import numpy as np
import pytest

cv2 = pytest.importorskip("cv2")
if not hasattr(cv2, "QRCodeEncoder"):
    pytest.skip("this OpenCV build has no QR encoder", allow_module_level=True)

from nigah_worker.checkin import CheckinLinker, CheckinService, read_cards  # noqa: E402
from nigah_worker.detection import TrackedPerson  # noqa: E402
from nigah_worker.pipeline import run_pipeline  # noqa: E402
from nigah_worker.rules import RestrictedZoneRule  # noqa: E402
from nigah_worker.sources import Frame  # noqa: E402
from nigah_worker.zones import Zone  # noqa: E402

W, H, FPS = 1280, 720, 10
T0 = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)
ZONE = Zone("server-room", "Server room", ((0.6, 0.0), (1.0, 0.0), (1.0, 1.0), (0.6, 1.0)))
SPOT = ((0.1, 0.4), (0.3, 0.4), (0.3, 1.0), (0.1, 1.0))
CARD_A, CARD_B = "A2B3C4D5E6F7G2H3I4J5K6L7MN", "Z7Y6X5W4V3U2T7S6R5Q4P3O2NM"


def qr(token: str, prefix: str = "SPX1:") -> np.ndarray:
    code = cv2.copyMakeBorder(cv2.QRCodeEncoder.create().encode(prefix + token), 3, 3, 3, 3, cv2.BORDER_CONSTANT, value=255)
    return cv2.cvtColor(cv2.resize(code, None, fx=4, fy=4, interpolation=cv2.INTER_NEAREST), cv2.COLOR_GRAY2BGR)


def show(image: np.ndarray, x: float, code: np.ndarray) -> None:
    h, w = code.shape[:2]
    image[390 - h // 2:390 - h // 2 + h, int(x) - w // 2:int(x) - w // 2 + w] = code


class Scene:
    """People as (track, x of their middle, card or None) per frame. Boxes are 160 px wide."""

    def __init__(self) -> None:
        self.frames: list[tuple[np.ndarray, list[TrackedPerson]]] = []

    def add(self, *people: tuple[int, float, str | None], n: int = 1) -> "Scene":
        image = np.full((H, W, 3), 90, np.uint8)
        tracked = []
        for track, x, card in people:
            cv2.rectangle(image, (int(x - 60), 220), (int(x + 60), 690), (60 + track * 20, 80, 70), -1)
            if card:
                show(image, x, qr(card))
            tracked.append(TrackedPerson(track, (x - 80, 200, x + 80, 700), 0.9))
        self.frames += [(image, tracked)] * n
        return self

    def walk(self, start: float, end: float, *others, track: int = 1, step: float = 40) -> "Scene":
        for x in np.arange(start, end, step if end > start else -step):
            self.add((track, float(x), None), *others)
        return self


def play(scene: Scene, session: str = "s1"):
    """The real pipeline: returns (events, reports) in the order they were handed over."""
    log: list[tuple[str, dict]] = []
    linker = CheckinLinker(lambda path, body: log.append((path, body)))
    linker.configure(ZONE.id, SPOT)

    class Tracker:
        def __init__(self) -> None:
            self.it = iter(scene.frames)

        def update(self, _image):
            return next(self.it)[1]

        def reset(self) -> None: ...

    frames = (Frame(image, i, T0 + timedelta(seconds=i / FPS), False) for i, (image, _) in enumerate(scene.frames))
    run_pipeline(frames, Tracker(), RestrictedZoneRule([ZONE]), lambda e: log.append(("event", e)), "cam-staging", session, threading.Event(), identity=linker)
    return log


def outcome(log) -> dict[int, str]:
    return {b["track_id"]: b["reason"] for path, b in log if path == "entries"}


def test_reads_a_printed_code_in_the_persons_box() -> None:
    image, people = Scene().add((1, 256, CARD_A)).frames[0]
    seen = read_cards(image, people[0].box)
    assert [c.token for c in seen] == [CARD_A] and abs(seen[0].x - 256) < 10 and abs(seen[0].y - 390) < 10


def test_other_codes_are_ignored() -> None:
    image, people = Scene().add((1, 256, None)).frames[0]
    image = image.copy()
    show(image, 256, qr("https://example.test/a", prefix=""))
    assert read_cards(image, people[0].box) == []


def test_cardholder_is_linked_and_the_alert_goes_first() -> None:
    log = play(Scene().add((1, 256, CARD_A), n=5).walk(256, 1000))
    assert [p for p, _ in log] == ["check-ins", "event", "entries"]
    checkin, event, entry = (b for _, b in log)
    assert checkin["token"] == CARD_A and entry["checkin_id"] == checkin["checkin_id"] and entry["reason"] == "linked"
    assert entry["event_id"] == event["event_id"] and "token" not in event and "token" not in entry


def test_someone_following_the_cardholder_is_not_linked() -> None:
    """Tailgating with a gap: the cardholder stays linked, the follower gets an alert of their own and no link."""
    scene = Scene().add((1, 256, CARD_A), n=5)
    for i in range(30):
        scene.add((1, 256 + 28 * i, None), (2, 40 + 28 * i, None))
    log = play(scene)
    assert outcome(log) == {1: "linked", 2: "no_check_in"}
    events = [b for p, b in log if p == "event"]
    assert len({e["idempotency_key"] for e in events}) == len(events) == 2


def test_someone_right_behind_the_cardholder_leaves_neither_confirmed() -> None:
    scene = Scene().add((1, 256, CARD_A), n=5)
    for i in range(30):
        scene.add((1, 256 + 28 * i, None), (2, 176 + 28 * i, None))  # half of the box shared
    assert outcome(play(scene)) == {1: "people_too_close", 2: "no_check_in"}


def test_two_people_at_the_spot_cannot_check_in() -> None:
    scene = Scene().add((1, 170, CARD_A), (2, 345, None), n=5).walk(170, 1000)
    assert outcome(play(scene)) == {1: "no_check_in"}


def test_a_card_held_by_somebody_else_does_not_count() -> None:
    scene = Scene()
    for _ in range(5):
        scene.add((1, 256, None), (2, 420, CARD_A))  # the person at the spot has no card, the one beside them does
    assert [p for p, _ in play(scene)] == []


def test_a_lost_track_ends_the_link() -> None:
    scene = Scene().add((1, 256, CARD_A), n=5).add(n=8).walk(400, 1000)  # gone for 0.8 s, then "the same" track
    assert outcome(play(scene)) == {1: "track_lost"}


def test_a_track_number_that_jumps_to_another_place_ends_the_link() -> None:
    scene = Scene().add((1, 256, CARD_A), n=5).walk(256, 400).add((1, 700, None)).walk(700, 1000)
    assert outcome(play(scene)) == {1: "track_lost"}


def test_a_new_track_number_does_not_inherit_the_link() -> None:
    scene = Scene().add((1, 256, CARD_A), n=5).walk(256, 500).walk(500, 1000, track=9)
    assert outcome(play(scene)) == {9: "no_check_in"}


def test_an_old_check_in_expires() -> None:
    scene = Scene().add((1, 256, CARD_A), n=5).walk(256, 500).add((1, 480, None), n=310).walk(480, 1000)
    assert outcome(play(scene)) == {1: "check_in_expired"}


def test_one_card_on_two_people_confirms_neither() -> None:
    scene = Scene().add((1, 256, CARD_A), n=5).walk(256, 600)  # person 1 waits outside while person 2 shows a copy
    scene.add((1, 600, None), (2, 256, CARD_A), n=8)
    for i in range(20):
        scene.add((1, 640 + 30 * i, None), (2, 256 + 40 * i, None))
    assert outcome(play(scene)) == {1: "card_seen_twice", 2: "card_seen_twice"}


def test_two_cards_on_one_person_confirm_nobody() -> None:
    scene = Scene().add((1, 256, CARD_A), n=5).add((1, 256, CARD_B), n=15).walk(256, 1000)
    assert outcome(play(scene)) == {1: "card_seen_twice"}


def test_a_failure_in_the_identity_part_never_stops_an_alert() -> None:
    events = []

    class Broken:
        def observe(self, *_a, **_k):
            raise RuntimeError("boom")

    scene = Scene().walk(256, 1000)
    tracks = iter(scene.frames)
    tracker = type("T", (), {"update": lambda self, _i: next(tracks)[1], "reset": lambda self: None})()
    frames = (Frame(image, i, T0 + timedelta(seconds=i / FPS), False) for i, (image, _) in enumerate(scene.frames))
    run_pipeline(frames, tracker, RestrictedZoneRule([ZONE]), events.append, "cam-staging", "s1", threading.Event(), identity=Broken())
    assert len(events) == 1


# ---------------------------------------------------------------- sending
def service(handler, **kw):
    import httpx

    return CheckinService("http://api.test", "ses_x", "cam-staging", "center", transport=httpx.MockTransport(handler), sleep=lambda _s: None, **kw)


def test_reports_are_retried_in_order_and_refusals_are_not() -> None:
    import httpx

    seen, answers = [], iter([503, 204, 422, 204])

    def handler(request):
        seen.append(request.url.path)
        return httpx.Response(next(answers))

    s = service(handler)
    assert s.send_one("check-ins", {}) and not s.send_one("entries", {}) and s.send_one("entries", {})
    assert (s.sent, s.failed, len(seen)) == (2, 1, 4)


def test_the_spot_comes_from_the_api_and_an_older_api_turns_it_off() -> None:
    import httpx

    answers = iter([httpx.Response(200, json={"enabled": True, "zone_id": "z", "spot": [{"x": 0, "y": 0}, {"x": 1, "y": 0}, {"x": 1, "y": 1}]}),
                    httpx.Response(500), httpx.Response(404)])
    s = service(lambda _r: next(answers))
    s.refresh_point()
    assert s.status()["on"]
    s.refresh_point()
    assert s.status()["on"]  # a failed check keeps the current spot
    s.refresh_point()
    assert not s.status()["on"]
