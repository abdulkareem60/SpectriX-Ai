"""Possible-weapon alerts in run_pipeline: occurrences, confirmation, restarts, background checks, and that zone
alerts are never held up by a slow weapon model."""

import threading
import time
from datetime import UTC, datetime, timedelta

import numpy as np
import pytest

from nigah_worker.detection import BackgroundWeaponDetector, TrackedPerson, WeaponDetection
from nigah_worker.pipeline import run_pipeline
from nigah_worker.rules import RestrictedZoneRule
from nigah_worker.sources import Frame
from nigah_worker.zones import Zone

T0 = datetime(2026, 12, 30, 9, 0, tzinfo=UTC)
KNIFE = WeaponDetection("knife", (10.0, 10.0, 30.0, 30.0), 0.8)
GUN_ELSEWHERE = WeaponDetection("gun", (40.0, 5.0, 60.0, 20.0), 0.7)


class NoPeople:
    def update(self, frame):
        return []

    def reset(self):
        pass


class InZone:
    """One person inside the zone from the first frame (a zone entry on frame 3, after confirmation)."""

    def update(self, frame):
        return [TrackedPerson(1, (20.0, 10.0, 40.0, 40.0), 0.9)]

    def reset(self):
        pass


class Script:
    """A weapon detector that returns a scripted list per call (then nothing)."""

    def __init__(self, script, delay: float = 0.0) -> None:
        self.script, self.calls, self.delay = list(script), 0, delay

    def update(self, image):
        time.sleep(self.delay)
        self.calls += 1
        return self.script.pop(0) if self.script else []


def frames(n: int, restart_at: int | None = None):
    img = np.zeros((48, 64, 3), np.uint8)
    return [Frame(img, i, T0 + timedelta(seconds=i / 10), restarted=i == restart_at) for i in range(n)]


def rule():
    return RestrictedZoneRule([Zone("z", "Z", ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)))])


class Evidence:
    def __init__(self):
        self.items = []

    def submit(self, camera_id, event_id, image, captured_at):
        self.items.append((camera_id, event_id, image.shape, captured_at))


def run(detector, n=12, tracker=None, evidence=None, **kw):
    sent = []
    run_pipeline(frames(n, kw.pop("restart_at", None)), tracker or NoPeople(), rule(), sent.append, "cam-1", "s1",
                 threading.Event(), weapon_detector=detector, evidence=evidence, **kw)
    return sent


def weapon_events(sent):
    return [e for e in sent if e["event_type"] == "weapon_detected"]


def test_one_occurrence_seen_in_many_checks_is_one_event():
    sent = run(Script([[KNIFE]] * 4), weapon_frame_interval=1)
    events = weapon_events(sent)
    assert len(events) == 1
    e = events[0]
    assert e["schema_version"] == "2.0" and e["weapon_class"] == "knife" and e["idempotency_key"] == "cam-1:s1:weapon:occurrence-1"


def test_two_places_or_classes_are_two_occurrences():
    sent = run(Script([[KNIFE, GUN_ELSEWHERE]]), weapon_frame_interval=1)
    assert sorted(e["weapon_class"] for e in weapon_events(sent)) == ["gun", "knife"]


def test_min_hits_needs_that_many_sightings_before_an_alert():
    assert weapon_events(run(Script([[KNIFE], [], [], [], [KNIFE]]), weapon_frame_interval=1, weapon_min_hits=2)) == []
    assert len(weapon_events(run(Script([[KNIFE], [KNIFE]]), weapon_frame_interval=1, weapon_min_hits=2))) == 1


def test_a_gap_longer_than_max_missed_starts_a_new_occurrence():
    script = [[KNIFE], [], [], [], [KNIFE]]
    assert len(weapon_events(run(Script(script), weapon_frame_interval=1, weapon_max_missed=2))) == 2
    assert len(weapon_events(run(Script(script), weapon_frame_interval=1, weapon_max_missed=5))) == 1


def test_the_detector_runs_on_every_nth_analysed_frame():
    det = Script([])
    run(det, n=12, weapon_frame_interval=3)
    assert det.calls == 4


def test_a_restart_gives_new_keys_and_never_reuses_an_occurrence_number():
    sent = run(Script([[KNIFE]] * 12), weapon_frame_interval=1, restart_at=6)
    keys = [e["idempotency_key"] for e in weapon_events(sent)]
    assert len(keys) == 2 and keys[0] != keys[1]
    assert keys[0].endswith("occurrence-1") and keys[1].endswith("occurrence-2")


def test_an_alert_carries_a_snapshot_of_the_checked_frame():
    ev = Evidence()
    sent = run(Script([[KNIFE]]), weapon_frame_interval=1, evidence=ev)
    e = weapon_events(sent)[0]
    assert e["evidence"]["kind"] == "snapshot" and [i[1] for i in ev.items] == [e["event_id"]]


def test_background_checks_raise_the_same_alerts():
    det = BackgroundWeaponDetector(Script([[KNIFE]] * 3))
    try:
        sent = []
        img = np.zeros((48, 64, 3), np.uint8)

        def slow_frames():
            for i in range(30):
                time.sleep(0.01)  # give the background thread time, as a live camera would
                yield Frame(img, i, T0 + timedelta(seconds=i / 10))

        run_pipeline(slow_frames(), NoPeople(), rule(), sent.append, "cam-1", "s1", threading.Event(),
                     weapon_detector=det, weapon_frame_interval=1)
        events = weapon_events(sent)
        assert len(events) == 1 and events[0]["weapon_class"] == "knife"
        # The event is timed by the frame the weapon was found in, not by when the check finished.
        assert datetime.fromisoformat(events[0]["occurred_at"].replace("Z", "+00:00")) < T0 + timedelta(seconds=3)
    finally:
        det.close()


def test_a_slow_weapon_model_does_not_delay_zone_alerts():
    """With a 0.5 s weapon model, 20 frames still run in well under a second and the zone entry is sent."""
    det = BackgroundWeaponDetector(Script([], delay=0.5))
    try:
        t = time.perf_counter()
        sent = run(det, n=20, tracker=InZone(), weapon_frame_interval=1)
        took = time.perf_counter() - t
        assert [e["event_type"] for e in sent] == ["restricted_zone_entry"]
        assert took < 0.4, took
        assert det.skipped > 0  # it checked only the frames it had time for
    finally:
        det.close()


def test_a_failing_check_is_counted_and_checks_continue():
    class Flaky:
        def __init__(self):
            self.n = 0

        def update(self, image):
            self.n += 1
            if self.n == 1:
                raise RuntimeError("bad frame")
            return [KNIFE]

    det = BackgroundWeaponDetector(Flaky())
    try:
        img = np.zeros((48, 64, 3), np.uint8)
        det.offer(img, T0)
        deadline = time.time() + 2
        while det.failures == 0 and time.time() < deadline:
            time.sleep(0.01)
        det.offer(img, T0)
        while det.checked == 0 and time.time() < deadline:
            time.sleep(0.01)
        assert det.failures == 1 and [r.detections for r in det.results()] == [[KNIFE]]
    finally:
        det.close()


def test_min_hits_must_be_positive():
    with pytest.raises(ValueError):
        run(Script([]), weapon_min_hits=0)


def test_weak_boxes_are_not_drawn_or_alerted():
    weak = WeaponDetection("knife", (10.0, 10.0, 30.0, 30.0), 0.5, weak=True)
    ev = Evidence()
    assert weapon_events(run(Script([[weak]] * 6), weapon_frame_interval=1, evidence=ev)) == [] and ev.items == []
