"""Requests from one device to stop another device's camera in the same private monitoring (for example the laptop
console stopping a linked phone).

The GPU runner holds the LiveKit credentials and only the GPU worker may send data in a room, so the API cannot
disconnect a phone itself. Instead each owner has a counter per camera ("*" for all of them). A camera device reads
the counters with its usual state check, remembers them when it starts, and stops itself when its own counter (or
"*") goes up, within one check (about 3 s). The devices are the owner's own linked devices, so this is a signal
between them, not an access control: who may see the room is still decided by the browser key.

Kept in memory in the one API process, like the proof replay guard. A restart forgets the counters; a device that
started before the restart then reads lower numbers and ignores them, so nothing stops by mistake.
"""

import threading

ALL = "*"


class CameraStops:
    def __init__(self, max_owners: int = 10_000) -> None:
        self._lock = threading.Lock()
        self._by_owner: dict[str, dict[str, int]] = {}
        self._max = max_owners

    def request(self, owner_id: str, camera: str = "") -> dict[str, int]:
        """Ask the device sending `camera` (every camera when empty) to stop. Returns the owner's counters."""
        key = camera or ALL
        with self._lock:
            if owner_id not in self._by_owner and len(self._by_owner) >= self._max:
                self._by_owner.clear()
            counters = self._by_owner.setdefault(owner_id, {})
            counters[key] = counters.get(key, 0) + 1
            return dict(counters)

    def counters(self, owner_id: str) -> dict[str, int]:
        with self._lock:
            return dict(self._by_owner.get(owner_id, {}))
