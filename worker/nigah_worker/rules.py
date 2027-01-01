"""Restricted-zone entry rule: turns per-frame tracks into entries, and groups close entries into one incident.

For each (track, zone):
  * ENTRY is confirmed when the person's anchor point is inside the zone for `confirm_frames`
    consecutive processed frames, each with score >= `min_score`. One entry is emitted then.
  * While the person stays inside, nothing more is emitted.
  * The person counts as LEFT after `exit_frames` consecutive frames outside (short jitter across
    the edge does not count).
  * If a track is not seen for longer than `track_gap_seconds`, its state is dropped. A short
    occlusion (same track ID returns sooner) therefore does not create a new entry.

Which entries alert:
  * Every person (track) opens an incident of their OWN. Two people entering together, or seconds apart, are two
    incidents and two notifications.
  * The SAME track coming back less than `reentry_cooldown_seconds` after the entry that opened its incident JOINS
    that incident (`joined`): it is counted there and does not alert again. The window is never extended, so
    somebody who keeps going in and out still alerts once per window.
  * The same track joins at most once per `JOIN_SPACING_SECONDS`, so standing on the edge of a zone does not
    inflate the count.
  * A tracker can lose a person who is standing in the zone and find them again under a new number. That new track
    joins the lost one's incident ONLY when it first appears inside the zone, in the same place, within
    `HANDOVER_SECONDS` of the one track that vanished there, and the two were never seen together. If the lost track
    is seen again next to it, they are two people after all and the second one alerts then.

Boxes that cannot be a person walking into the zone are ignored for entry (they still count as "seen", like a
low-score box): one covering more than `max_box_area` of the frame, or more than `side_cut_area` while cut off by the
frame's left or right edge. On the real-phone test (2026-12-27) a hand close to the lens was detected as a person at
0.85 and 0.92 with boxes of 70% and 45% of the frame, and alerted twice. Real people in view, standing or seated close
to a webcam, were up to 54% of the frame and cut off by the bottom edge only. Measured in worker/README.md. Set either to
None to switch it off.

Known limit: a person who is lost for longer, or found somewhere else, gets a second alert. The rule cannot tell them
from a different person, and in a restricted area an extra alert is the safe mistake.
"""

from dataclasses import dataclass, field
from datetime import datetime

from .detection import TrackedPerson
from .zones import Zone, anchor_point

JOIN_SPACING_SECONDS = 3.0
HANDOVER_SECONDS = 1.0
HANDOVER_MIN_IOU = 0.5

Box = tuple[float, float, float, float]


@dataclass(frozen=True)
class ZoneEntry:
    zone_id: str
    track_id: int
    occurred_at: datetime  # UTC time of the frame that confirmed entry
    score: float  # highest detector score during the confirmation frames
    visit: int  # 1 for the first entry of this track into this zone, 2 for a re-entry, ...
    joined: bool = False  # True: belongs to an incident that is already open, so it must not alert again
    incident_track_id: int | None = None  # the entry that opened the incident (itself, unless `joined`)
    incident_visit: int | None = None


@dataclass
class _State:
    inside: bool = False
    in_streak: int = 0
    out_streak: int = 0
    streak_max_score: float = 0.0
    last_seen: datetime | None = None
    last_box: Box | None = None
    first_seen: datetime | None = None
    first_box: Box | None = None
    born_inside: bool = False  # the first time this track was seen, it was already inside the zone


@dataclass(frozen=True)
class _Incident:
    track_id: int
    visit: int
    opened_at: datetime


def _iou(a: Box, b: Box) -> float:
    w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0.0
    both = w * h
    return both / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - both)


@dataclass
class RestrictedZoneRule:
    zones: list[Zone]
    min_score: float = 0.40
    confirm_frames: int = 3
    exit_frames: int = 5
    track_gap_seconds: float = 5.0
    reentry_cooldown_seconds: float = 30.0
    anchor: str = "bottom_center"
    max_box_area: float | None = 0.60
    side_cut_area: float | None = 0.30
    _states: dict[tuple[int, str], _State] = field(default_factory=dict, init=False, repr=False)
    _incidents: dict[tuple[int, str], _Incident] = field(default_factory=dict, init=False, repr=False)  # newest per (track, zone)
    # (new track, zone) -> the lost track it was taken to be, while that can still turn out to be wrong
    _handovers: dict[tuple[int, str], int] = field(default_factory=dict, init=False, repr=False)
    # (track, zone) -> entries emitted and when the last one was. Kept after a track is forgotten or a zone is
    # redrawn: a visit number used twice would merge a new incident into an old one.
    _visits: dict[tuple[int, str], tuple[int, datetime]] = field(default_factory=dict, init=False, repr=False)

    def update(self, people: list[TrackedPerson], now: datetime, width: int, height: int) -> list[ZoneEntry]:
        events: list[ZoneEntry] = []
        present = {p.track_id for p in people}
        for person in people:
            ax, ay = anchor_point(person.box, width, height, self.anchor)
            for zone in self.zones:
                key = (person.track_id, zone.id)
                in_polygon = zone.contains(ax, ay)
                st = self._states.get(key)
                if st is None:
                    st = self._states[key] = _State(first_seen=now, first_box=person.box, born_inside=in_polygon)
                st.last_seen, st.last_box = now, person.box
                if in_polygon and person.score >= self.min_score and self.could_be_entering(person.box, width, height):
                    st.out_streak = 0
                    if st.inside:
                        if self._handovers.get(key) in present:  # seen side by side: not the same person after all
                            del self._handovers[key]
                            events.append(self._open(zone.id, person.track_id, now, round(person.score, 4)))
                        continue
                    st.in_streak += 1
                    st.streak_max_score = max(st.streak_max_score, person.score)
                    if st.in_streak >= self.confirm_frames:
                        st.inside = True
                        entry = self._enter(zone.id, person.track_id, now, round(st.streak_max_score, 4))
                        if entry:
                            events.append(entry)
                else:
                    st.in_streak = 0
                    st.streak_max_score = 0.0
                    if st.inside:
                        st.out_streak += 1
                        if st.out_streak >= self.exit_frames:
                            st.inside = False
                            st.out_streak = 0
        self._forget_stale(now)
        return events

    def could_be_entering(self, box: Box, width: int, height: int) -> bool:
        """False for a box too big to be someone in the scene: a hand or object close to the lens."""
        x1, _, x2, _ = box
        area = (x2 - x1) * (box[3] - box[1]) / (width * height)
        if self.max_box_area is not None and area > self.max_box_area:
            return False
        side_cut = x1 <= 0.02 * width or x2 >= 0.98 * width
        return not (self.side_cut_area is not None and side_cut and area > self.side_cut_area)

    def _enter(self, zone_id: str, track_id: int, now: datetime, score: float) -> ZoneEntry | None:
        key = (track_id, zone_id)
        incident = self._incidents.get(key)
        if incident is None:
            lost = self._lost_track(zone_id, track_id)
            if lost is not None:
                incident = self._incidents.get((lost, zone_id))
                if incident is not None:
                    self._incidents[key], self._handovers[key] = incident, lost
                    return self._join(zone_id, track_id, now, score, incident)
        if incident is None or (now - incident.opened_at).total_seconds() >= self.reentry_cooldown_seconds:
            return self._open(zone_id, track_id, now, score)
        _, last = self._visits.get(key, (0, None))
        if last is not None and (now - last).total_seconds() < JOIN_SPACING_SECONDS:
            return None
        return self._join(zone_id, track_id, now, score, incident)

    def _count(self, zone_id: str, track_id: int, now: datetime) -> int:
        visit = self._visits.get((track_id, zone_id), (0, now))[0] + 1
        self._visits[(track_id, zone_id)] = (visit, now)
        return visit

    def _open(self, zone_id: str, track_id: int, now: datetime, score: float) -> ZoneEntry:
        visit = self._count(zone_id, track_id, now)
        self._incidents[(track_id, zone_id)] = _Incident(track_id, visit, now)
        self._handovers.pop((track_id, zone_id), None)
        return ZoneEntry(zone_id, track_id, now, score, visit, False, track_id, visit)

    def _join(self, zone_id: str, track_id: int, now: datetime, score: float, incident: _Incident) -> ZoneEntry:
        return ZoneEntry(zone_id, track_id, now, score, self._count(zone_id, track_id, now), True, incident.track_id, incident.visit)

    def _lost_track(self, zone_id: str, track_id: int) -> int | None:
        """The track this new one continues: exactly one that was inside the zone and vanished where this one appeared,
        just before it did. Anything less certain returns None, so the entry alerts."""
        new = self._states[(track_id, zone_id)]
        if not new.born_inside:
            return None
        taken = {old for (_, z), old in self._handovers.items() if z == zone_id}
        found = [other for (other, z), st in self._states.items()
                 if z == zone_id and other != track_id and st.inside and other not in taken and st.last_seen < new.first_seen
                 and (new.first_seen - st.last_seen).total_seconds() <= HANDOVER_SECONDS
                 and _iou(st.last_box, new.first_box) >= HANDOVER_MIN_IOU]
        return found[0] if len(found) == 1 else None

    def reset(self) -> None:
        """Forget everything. Visit numbers start again, so the caller must also start a new session ID."""
        self._states.clear()
        self._incidents.clear()
        self._handovers.clear()
        self._visits.clear()

    def set_zones(self, zones: list[Zone]) -> None:
        """Replace the zones between frames (e.g. after an edit saved through the API).

        State is kept for zones whose id and shape are unchanged, so nobody is alerted twice for them.
        For a changed or removed zone the state is dropped: a person standing inside a changed zone
        is treated as a new entry and opens a new incident after `confirm_frames`, which is the safe behaviour
        for a restricted area.
        """
        old = {z.id: z.points for z in self.zones}
        unchanged = {z.id for z in zones if old.get(z.id) == z.points}
        self._states = {k: s for k, s in self._states.items() if k[1] in unchanged}
        self._incidents = {k: i for k, i in self._incidents.items() if k[1] in unchanged}
        self._handovers = {k: o for k, o in self._handovers.items() if k[1] in unchanged}
        self.zones = list(zones)

    def is_inside(self, track_id: int, zone_id: str) -> bool:
        st = self._states.get((track_id, zone_id))
        return bool(st and st.inside)

    def _forget_stale(self, now: datetime) -> None:
        stale = [k for k, s in self._states.items() if s.last_seen and (now - s.last_seen).total_seconds() > self.track_gap_seconds]
        for k in stale:
            del self._states[k]
            self._handovers.pop(k, None)
        window = max(self.reentry_cooldown_seconds, self.track_gap_seconds)
        self._incidents = {k: i for k, i in self._incidents.items()
                           if k in self._states or (now - i.opened_at).total_seconds() < window}
