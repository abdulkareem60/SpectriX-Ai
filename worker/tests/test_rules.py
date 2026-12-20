"""Entry confirmation, no repeat alerts while inside, exit hysteresis, tracking gaps, re-entry cooldown."""

from datetime import UTC, datetime, timedelta

from nigah_worker.detection import TrackedPerson
from nigah_worker.rules import RestrictedZoneRule
from nigah_worker.zones import Zone

W, H = 1000, 1000
ZONE = Zone("zone-a", "A", ((0.5, 0.0), (1.0, 0.0), (1.0, 1.0), (0.5, 1.0)))  # right half
T0 = datetime(2026, 11, 11, 6, 0, 0, tzinfo=UTC)


def person(track: int, inside: bool, score: float = 0.9) -> TrackedPerson:
    x = 750 if inside else 250
    return TrackedPerson(track, (x - 20, 400, x + 20, 600), score)  # feet at y=600


def rule(**kw) -> RestrictedZoneRule:
    defaults = dict(min_score=0.4, confirm_frames=3, exit_frames=3, track_gap_seconds=2.0, reentry_cooldown_seconds=10.0)
    return RestrictedZoneRule([ZONE], **(defaults | kw))


def play(r: RestrictedZoneRule, frames: list[list[TrackedPerson]], fps: float = 10.0, start: datetime = T0):
    out = []
    for i, people in enumerate(frames):
        out += r.update(people, start + timedelta(seconds=i / fps), W, H)
    return out


def test_entry_needs_confirm_frames_then_fires_once() -> None:
    r = rule()
    events = play(r, [[person(1, False)]] * 3 + [[person(1, True)]] * 2)
    assert events == []  # only 2 frames inside so far
    events = play(r, [[person(1, True)]], start=T0 + timedelta(seconds=1))
    assert len(events) == 1
    e = events[0]
    assert (e.zone_id, e.track_id, e.visit, e.score) == ("zone-a", 1, 1, 0.9)


def test_standing_inside_for_a_long_time_alerts_only_once() -> None:
    events = play(rule(), [[person(7, True)]] * 600)  # one minute at 10 fps
    assert len(events) == 1


def test_brief_flicker_outside_is_not_an_exit() -> None:
    frames = [[person(1, True)]] * 5 + [[person(1, False)]] * 2 + [[person(1, True)]] * 5
    assert len(play(rule(reentry_cooldown_seconds=0), frames)) == 1


def test_short_tracking_gap_does_not_create_a_new_alert() -> None:
    frames = [[person(1, True)]] * 5 + [[]] * 10 + [[person(1, True)]] * 5  # lost for 1 s < 2 s gap
    assert len(play(rule(reentry_cooldown_seconds=0), frames)) == 1


def test_long_gap_forgets_track_and_alerts_again_as_a_new_visit() -> None:
    frames = [[person(1, True)]] * 5 + [[]] * 40 + [[person(1, True)]] * 5  # lost for 4 s > 2 s gap
    events = play(rule(reentry_cooldown_seconds=0), frames)
    assert [(e.visit, e.joined) for e in events] == [(1, False), (2, False)]  # a reused visit number would hide it in the old incident


def test_reentry_within_cooldown_joins_the_open_incident() -> None:
    frames = [[person(1, True)]] * 5 + [[person(1, False)]] * 40 + [[person(1, True)]] * 5  # back after 4 s
    assert [(e.visit, e.joined) for e in play(rule(track_gap_seconds=60), frames)] == [(1, False), (2, True)]


def test_standing_on_the_edge_does_not_inflate_the_count() -> None:
    frames = ([[person(1, True)]] * 4 + [[person(1, False)]] * 4) * 11  # in and out every 0.8 s for 8.8 s
    assert len(play(rule(), frames)) <= 3


def walk(*visits: tuple[float, int], fps: float = 10.0, seconds: float = 100) -> list[list[TrackedPerson]]:
    """Each visit: 2 s inside from `start`, under that track ID."""
    return [[person(t, True) for start, t in visits if start <= i / fps < start + 2] for i in range(int(seconds * fps))]


def test_new_track_ids_within_the_window_join_one_incident() -> None:
    """The staging walk of 2026-12-20: one person, four track IDs, alerts 0, 22, 41 and 54 s in."""
    events = play(rule(reentry_cooldown_seconds=30, track_gap_seconds=5), walk((0, 1), (22, 3), (41, 4), (54, 5)))
    assert [(e.track_id, e.joined, e.incident_track_id) for e in events] == [(1, False, 1), (3, True, 1), (4, False, 4), (5, True, 4)]


def test_window_is_not_extended_by_joining_entries() -> None:
    events = play(rule(reentry_cooldown_seconds=30, track_gap_seconds=5), walk(*((s, s) for s in range(0, 100, 10))))
    assert [e.track_id for e in events if not e.joined] == [0, 30, 60, 90]  # going in and out all the time still alerts


def test_zones_have_their_own_incident() -> None:
    r = RestrictedZoneRule([ZONE, Zone("zone-b", "B", ZONE.points)], confirm_frames=3)
    assert [(e.zone_id, e.joined) for e in play(r, [[person(1, True)]] * 5)] == [("zone-a", False), ("zone-b", False)]


def test_redrawn_zone_opens_a_new_incident_under_a_new_key() -> None:
    r = rule()
    first = play(r, [[person(1, True)]] * 5)
    r.set_zones([Zone("zone-a", "A", ((0.6, 0.0), (1.0, 0.0), (1.0, 1.0), (0.6, 1.0)))])
    second = play(r, [[person(1, True)]] * 5, start=T0 + timedelta(seconds=2))
    assert [(e.joined, e.incident_visit) for e in first + second] == [(False, 1), (False, 2)]


def test_reentry_after_cooldown_alerts_with_next_visit_number() -> None:
    frames = [[person(1, True)]] * 5 + [[person(1, False)]] * 120 + [[person(1, True)]] * 5  # back after ~12 s
    events = play(rule(reentry_cooldown_seconds=10, track_gap_seconds=60), frames)
    assert [e.visit for e in events] == [1, 2]


def test_low_score_frames_do_not_count() -> None:
    assert play(rule(), [[person(1, True, score=0.3)]] * 20) == []


def test_two_people_together_are_two_entries_of_one_incident() -> None:
    events = play(rule(), [[person(1, True), person(2, True), person(3, False)]] * 30)
    assert sorted((e.track_id, e.joined) for e in events) == [(1, False), (2, True)]  # both counted, one alert


def test_score_is_highest_during_confirmation() -> None:
    frames = [[person(1, True, 0.5)], [person(1, True, 0.8)], [person(1, True, 0.6)]]
    assert play(rule(), frames)[0].score == 0.8


def test_reset_forgets_everything() -> None:
    r = rule()
    play(r, [[person(1, True)]] * 5)
    r.reset()
    assert len(play(r, [[person(1, True)]] * 5, start=T0 + timedelta(seconds=1))) == 1
