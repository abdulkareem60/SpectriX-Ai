"""One weapon must be one incident, and two weapons must stay two (staging test 2026-12-30: 3 pistols gave up to 6)."""

import json
from pathlib import Path

import pytest

from nigah_worker.detection import WeaponDetection
from nigah_worker.pipeline import _WeaponOccurrences

FOOTAGE = json.loads((Path(__file__).parent / "fixtures/weapon_m9_detections.json").read_text(encoding="utf-8"))["frames"]
TIMINGS = [(stride, start) for stride in (3, 4, 5, 6) for start in range(stride)]  # 10 to 5 checks a second


def gun(x, y, w=100, h=100, score=0.8, kind="gun"):
    return WeaponDetection(kind, (float(x), float(y), float(x + w), float(y + h)), score, score < 0.6)


def alerts(checks, max_missed=10, min_hits=2):
    occurrences = _WeaponOccurrences(max_missed=max_missed, min_hits=min_hits)
    return [d for found in checks for d, _ in occurrences.update(found)]


def pistol(d):
    """Which of the three real pistols a box in the footage is on (they never swap sides)."""
    x1, _, x2, _ = d.box
    return "left edge" if x2 < 150 else "middle" if x2 < 620 else "front"


@pytest.mark.parametrize("drop", [0, 0.04, 0.06])
@pytest.mark.parametrize("stride,start", TIMINGS)
def test_real_footage_gives_one_alert_per_pistol_and_hides_none(stride, start, drop):
    """`drop`: live video compression lowers the scores a little, so a pistol in view dips below the alert confidence
    for a second; on staging that gave a second alert for the same pistol (2026-12-30, Modal v11)."""
    checks = [[WeaponDetection(c, tuple(b), s - drop, s - drop < 0.6) for c, s, *b in row if s - drop >= 0.45]
              for _, row in FOOTAGE[start::stride]]
    names = [pistol(d) for d in alerts(checks)]
    assert len(names) == len(set(names)), names
    # Every pistol found in two checks in a row must have alerted.
    seen = [{pistol(d) for d in found if not d.weak} for found in checks]
    assert set().union(*(a & b for a, b in zip(seen, seen[1:]))) <= set(names)


def test_two_boxes_on_one_gun_are_one_alert():
    """The gun alone and the gun with the hand (real boxes); which one scores higher changes between checks."""
    alone, with_hand = WeaponDetection("gun", (909, 135, 1140, 228), 0.7), WeaponDetection("gun", (912, 127, 1140, 332), 0.7)
    assert len(alerts([[with_hand], [with_hand, alone], [alone, with_hand], [alone], [with_hand]])) == 1


def test_a_gun_that_moves_fast_is_one_alert():
    """Real boxes 0.12 s apart: they overlap too little for the IoU rule alone."""
    a, b = WeaponDetection("gun", (728, 408, 942, 657), 0.86), WeaponDetection("gun", (841, 305, 1069, 537), 0.86)
    c = WeaponDetection("gun", (884, 287, 1119, 504), 0.73)
    assert len(alerts([[a], [a], [b], [c], [c]])) == 1


def test_a_false_box_that_jumps_around_does_not_confirm_itself():
    """Real false knife boxes on a target post (scores up to 0.68 on staging): near each other, hardly overlapping."""
    a, b = WeaponDetection("knife", (697, 360, 751, 637), 0.65), WeaponDetection("knife", (677, 217, 758, 469), 0.65)
    assert alerts([[a], [b]]) == []


def test_weak_boxes_do_not_help_an_unconfirmed_one():
    assert alerts([[gun(100, 100)]] + [[WEAK]] * 11 + [[gun(100, 100)]]) == []


def test_two_guns_side_by_side_are_two_alerts():
    assert len(alerts([[gun(100, 100), gun(205, 100)]] * 5)) == 2


def test_two_guns_side_by_side_that_both_move_stay_two_alerts():
    assert len(alerts([[gun(100 + 40 * i, 100), gun(205 + 40 * i, 100)] for i in range(8)])) == 2


def test_a_second_gun_that_appears_beside_the_first_still_alerts():
    assert len(alerts([[gun(100, 100)]] * 4 + [[gun(100, 100), gun(190, 100)]] * 4)) == 2


def test_a_small_gun_inside_a_much_larger_box_still_alerts():
    assert len(alerts([[gun(100, 100, 400, 400), gun(300, 300, 80, 60)]] * 3)) == 2


def test_a_gun_and_a_knife_in_the_same_place_are_two_alerts():
    assert len(alerts([[gun(100, 100), gun(105, 100, kind="knife")]] * 3)) == 2


def test_a_gun_elsewhere_right_after_the_first_left_alerts():
    assert len(alerts([[gun(100, 100)]] * 3 + [[gun(600, 100)]] * 3)) == 2


def test_a_gun_that_left_and_came_back_alerts_again():
    one = [[gun(100, 100)]] * 3
    assert len(alerts(one + [[]] * 11 + one)) == 2
    assert len(alerts(one + [[]] * 10 + one)) == 1


def test_one_check_with_two_boxes_on_one_gun_is_one_sighting():
    assert alerts([[gun(100, 100), gun(100, 100, 100, 50)]]) == []  # min_hits is 2


WEAK = gun(100, 100, score=0.5)


def test_weak_boxes_never_alert():
    assert alerts([[WEAK]] * 20) == []
    assert alerts([[gun(100, 100)], [WEAK], [WEAK]]) == []  # one clear sighting is still one


def test_a_gun_whose_score_dips_for_a_while_is_one_alert():
    assert len(alerts([[gun(100, 100)]] * 3 + [[WEAK]] * 15 + [[gun(100, 100)]] * 3)) == 1


def test_something_gun_like_left_behind_does_not_hide_a_return_for_long():
    assert len(alerts([[gun(100, 100)]] * 3 + [[WEAK]] * 21 + [[gun(100, 100)]] * 3)) == 2


def test_a_new_gun_beside_a_dipping_one_alerts():
    assert len(alerts([[gun(100, 100)]] * 3 + [[WEAK, gun(150, 100)]] * 3)) == 2
