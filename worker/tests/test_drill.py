"""The proof drill and the picture check, with a scripted detector (no model)."""

import json
from datetime import UTC, datetime

import cv2
import httpx
import numpy as np
import pytest

from nigah_worker.drill import PERSON, PICTURES, DrillRunner, place, run_drill
from nigah_worker.picture import FROZEN_SECONDS, PictureCheck
from nigah_worker.preview import PreviewUploader
from nigah_worker.zones import Zone

RULE = (0.40, 3, 5, 5.0, 30.0, "center")
GATE = Zone(id="gate", name="Gate", points=[(0.5, 0.2), (0.9, 0.2), (0.9, 0.9), (0.5, 0.9)])
YARD = Zone(id="yard", name="Yard", points=[(0.0, 0.3), (0.3, 0.3), (0.3, 0.9), (0.0, 0.9)])


def scene(seed: int = 1, noise: float = 2.0) -> np.ndarray:
    base = np.zeros((360, 640, 3), np.float32) + np.linspace(60, 180, 640, dtype=np.float32)[None, :, None]
    cv2.rectangle(base, (80, 60), (260, 300), (40, 90, 200), -1)
    cv2.rectangle(base, (330, 200), (600, 340), (200, 200, 190), 4)
    return np.clip(base + np.random.default_rng(seed).normal(0, noise, base.shape), 0, 255).astype(np.uint8)


def differs(original: np.ndarray, score: float = 0.9, left_of: float = 1.0):
    """A perfect detector: finds what was drawn into the picture, unless it is right of `left_of`."""
    def detect(image: np.ndarray) -> np.ndarray:
        ys, xs = np.where(np.abs(image.astype(int) - original).max(axis=2) > 0)
        if not len(xs) or xs.min() > left_of * image.shape[1]:
            return np.zeros((0, 6), np.float32)
        return np.array([[xs.min(), ys.min(), xs.max(), ys.max(), score, 0]], np.float32)
    return detect


def test_a_working_detector_and_rule_pass_and_the_real_picture_is_untouched() -> None:
    picture = scene()
    before = picture.copy()
    result, shown = run_drill(picture, [GATE], differs(before), RULE)
    assert result == {"outcome": "entered", "pictures": PICTURES, "seen": PICTURES, "score": pytest.approx(0.9), "zone_id": "gate"}
    assert np.array_equal(picture, before) and not np.array_equal(shown, before)


def test_every_way_it_can_fail_has_its_own_name() -> None:
    picture = scene()
    assert run_drill(picture, [], differs(picture), RULE)[0] == {"outcome": "no_zones"}
    assert run_drill(picture, [GATE], lambda _: np.zeros((0, 6), np.float32), RULE)[0]["outcome"] == "not_seen"
    elsewhere = np.array([[0, 0, 40, 90, 0.99, 0]], np.float32)  # a real person somewhere else must not make it pass
    assert run_drill(picture, [GATE], lambda _: elsewhere, RULE)[0]["outcome"] == "not_seen"
    assert run_drill(picture, [GATE], differs(picture, score=0.36), RULE)[0]["outcome"] == "not_entered"  # below the rule's score


def test_the_worst_zone_decides() -> None:
    picture = scene()
    result, _ = run_drill(picture, [YARD, GATE], differs(picture, left_of=0.4), RULE)
    assert (result["outcome"], result["zone_id"]) == ("not_seen", "gate")


@pytest.mark.parametrize("anchor", ["center", "bottom_center"])
@pytest.mark.parametrize("zone", [GATE, YARD, Zone(id="l", name="L", points=[(0, 0), (1, 0), (1, 0.2), (0.2, 0.2), (0.2, 1), (0, 1)])])
def test_the_test_person_stands_inside_the_zone(zone, anchor) -> None:
    x, y, w, h = place(zone, 640, 360, 0.35, anchor)
    assert zone.contains((x + w / 2) / 640, (y + (h / 2 if anchor == "center" else h)) / 360)


def test_runner_sends_one_result_per_drill_even_when_asked_again() -> None:
    sent = []
    runner = DrillRunner("http://api", "ses_x", "cam-1", differs(scene()), lambda: (scene(), [GATE]), RULE,
                         transport=httpx.MockTransport(lambda r: sent.append((r.url.path, json.loads(r.content))) or httpx.Response(204)))
    for _ in range(3):
        runner.start("d1")
        runner._thread.join()
    assert [p for p, _ in sent] == ["/v1/worker/drills/d1"] and sent[0][1]["outcome"] == "entered"
    runner._detect = lambda _: 1 / 0
    runner.run("d2")
    assert sent[-1] == ("/v1/worker/drills/d2", {"outcome": "error"})
    runner.close()


def test_preview_reports_the_picture_and_passes_the_drill_on() -> None:
    asked, headers = [], []
    up = PreviewUploader("http://api", "k", "cam-1", on_drill=asked.append,
                         transport=httpx.MockTransport(lambda r: headers.append(r.headers.get("x-picture")) or httpx.Response(204, headers={"X-Drill": "d1"})))
    up.send_once(scene(), datetime.now(UTC))
    up.picture = "frozen"
    up.send_once(scene(), datetime.now(UTC))
    assert headers == [None, "frozen"] and asked == ["d1", "d1"]
    up.close()


def run(check: PictureCheck, pictures, start: float = 0.0, step: float = 0.5) -> list:
    return [check.update(p, start + n * step) for n, p in enumerate(pictures)]


def test_a_still_room_is_not_frozen_but_a_repeated_picture_is() -> None:
    check = PictureCheck()
    assert set(run(check, [scene(n, noise=0.6) for n in range(120)])) == {None}
    seen = run(check, [scene(5)] * 80, start=60.0)
    assert seen[0] is None and seen[-1] == "frozen" and seen.index("frozen") * 0.5 <= FROZEN_SECONDS + 1
    back = run(check, [scene(100 + n) for n in range(24)], start=100.0)
    assert back[-1] is None and back.index(None) * 0.5 <= FROZEN_SECONDS / 2 + 1


def test_dark_and_covered_need_to_last() -> None:
    noise = np.random.default_rng(0)
    black = [np.clip(noise.normal(3, 2, (360, 640, 3)), 0, 255).astype(np.uint8) for _ in range(16)]
    hand = [np.clip(noise.normal(95, 4, (360, 640, 3)), 0, 255).astype(np.uint8) for _ in range(16)]
    assert run(PictureCheck(), black)[-1] == "dark" and run(PictureCheck(), hand)[-1] == "covered"
    assert set(run(PictureCheck(), [scene(0), *hand[:6], scene(1), *hand[:6], scene(2)])) == {None}


def test_the_test_person_ships_with_the_worker() -> None:
    image = cv2.imread(str(PERSON), cv2.IMREAD_UNCHANGED)
    assert image is not None and image.shape[2] == 4
