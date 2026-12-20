"""Restricted-zone entry rule: turns per-frame tracks into entries, and groups close entries into one incident.

For each (track, zone):
  * ENTRY is confirmed when the person's anchor point is inside the zone for `confirm_frames`
    consecutive processed frames, each with score >= `min_score`. One entry is emitted then.
  * While the person stays inside, nothing more is emitted.
  * The person counts as LEFT after `exit_frames` consecutive frames outside (short jitter across
    the edge does not count).
  * If a track is not seen for longer than `track_gap_seconds`, its state is dropped. A short
    occlusion (same track ID returns sooner) therefore does not create a new entry.

For each zone:
  * The first entry OPENS an incident. Every entry confirmed less than `reentry_cooldown_seconds` after
    that one, by ANY track, JOINS it (`joined`): it is counted there and does not alert again. The tracker
    often gives a returning person a new track ID, so a wait per track cannot stop repeated alerts.
  * The window is measured from the entry that opened the incident and is never extended, so somebody who
    keeps going in and out still alerts once per window.
  * The same track joins at most once per `JOIN_SPACING_SECONDS`, so standing on the edge of a zone does
    not inflate the count.

Known limit: a DIFFERENT person who enters within the window joins the open incident. They are counted and
get their own snapshot, but not their own alert.
"""

from dataclasses import dataclass, field
from datetime import datetime

from .detection import TrackedPerson
from .zones import Zone, anchor_point

JOIN_SPACING_SECONDS = 3.0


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


@dataclass(frozen=True)
class _Incident:
    track_id: int
    visit: int
    opened_at: datetime


@dataclass
class RestrictedZoneRule:
    zones: list[Zone]
    min_score: float = 0.40
    confirm_frames: int = 3
    exit_frames: int = 5
    track_gap_seconds: float = 5.0
    reentry_cooldown_seconds: float = 30.0
    anchor: str = "bottom_center"
    _states: dict[tuple[int, str], _State] = field(default_factory=dict, init=False, repr=False)
    _incidents: dict[str, _Incident] = field(default_factory=dict, init=False, repr=False)  # newest per zone
    # (track, zone) -> entries emitted and when the last one was. Kept after a track is forgotten or a zone is
    # redrawn: a visit number used twice would merge a new incident into an old one.
    _visits: dict[tuple[int, str], tuple[int, datetime]] = field(default_factory=dict, init=False, repr=False)

    def update(self, people: list[TrackedPerson], now: datetime, width: int, height: int) -> list[ZoneEntry]:
        events: list[ZoneEntry] = []
        for person in people:
            ax, ay = anchor_point(person.box, width, height, self.anchor)
            for zone in self.zones:
                st = self._states.setdefault((person.track_id, zone.id), _State())
                st.last_seen = now
                if zone.contains(ax, ay) and person.score >= self.min_score:
                    st.out_streak = 0
                    if st.inside:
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

    def _enter(self, zone_id: str, track_id: int, now: datetime, score: float) -> ZoneEntry | None:
        count, last = self._visits.get((track_id, zone_id), (0, None))
        incident = self._incidents.get(zone_id)
        joined = incident is not None and (now - incident.opened_at).total_seconds() < self.reentry_cooldown_seconds
        if joined and last is not None and (now - last).total_seconds() < JOIN_SPACING_SECONDS:
            return None
        visit = count + 1
        self._visits[(track_id, zone_id)] = (visit, now)
        if not joined:
            incident = self._incidents[zone_id] = _Incident(track_id, visit, now)
        return ZoneEntry(zone_id, track_id, now, score, visit, joined, incident.track_id, incident.visit)

    def reset(self) -> None:
        """Forget everything. Visit numbers start again, so the caller must also start a new session ID."""
        self._states.clear()
        self._incidents.clear()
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
        self._incidents = {k: i for k, i in self._incidents.items() if k in unchanged}
        self.zones = list(zones)

    def is_inside(self, track_id: int, zone_id: str) -> bool:
        st = self._states.get((track_id, zone_id))
        return bool(st and st.inside)

    def _forget_stale(self, now: datetime) -> None:
        stale = [k for k, s in self._states.items() if s.last_seen and (now - s.last_seen).total_seconds() > self.track_gap_seconds]
        for k in stale:
            del self._states[k]
