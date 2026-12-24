"""Alert evidence: the analysed frame (zone and boxes drawn in) that triggered a restricted-zone alert.

The worker publishes the event first (so the alert is never delayed) with an evidence reference
`evidence/<camera_id>/<event_id>.jpg`, then uploads that JPEG here. Operators read it with
GET /v1/evidence/<camera_id>/<event_id>.jpg. Snapshots are write-once: a retried upload keeps the first image.
"""

import re
from datetime import UTC, datetime

from ..errors import ApiError
from ..repositories.base import EvidenceRepository, StoredEvidence
from .previews import looks_like_jpeg

MAX_EVIDENCE_BYTES = 512 * 1024  # a 640-px JPEG at quality 80 is typically 40-100 KB; Firestore allows 1 MiB a document
EVIDENCE_FILE_RE = re.compile(r"^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jpg$")


def evidence_uri(camera_id: str, event_id: str) -> str:
    return f"evidence/{camera_id}/{event_id}.jpg"


def parse_file_name(file_name: str) -> str:
    m = EVIDENCE_FILE_RE.match(file_name)
    if not m:
        raise ApiError(404, "evidence_not_found", "Evidence not found.")
    return m.group(1)


class EvidenceService:
    def __init__(self, repo: EvidenceRepository, max_bytes: int = MAX_EVIDENCE_BYTES) -> None:
        self._repo = repo
        self.max_bytes = max_bytes

    def put(self, camera_id: str, event_id: str, image: bytes, captured_at: datetime | None,
            owner_id: str | None = None, session_id: str | None = None) -> bool:
        """Store the snapshot as `owner_id`'s (from the sender's credential). Returns False if one was already stored
        for this event (kept unchanged)."""
        if len(image) > self.max_bytes:
            raise ApiError(413, "evidence_too_large", f"Evidence images must be at most {self.max_bytes} bytes.")
        if not looks_like_jpeg(image):
            raise ApiError(422, "invalid_evidence", "Evidence must be a complete JPEG image.")
        return self._repo.put(camera_id, event_id, StoredEvidence(camera_id, image, captured_at, datetime.now(UTC), owner_id, session_id))

    def get(self, camera_id: str, event_id: str, owner_id: str) -> StoredEvidence:
        """Only the owner's snapshot. Another owner's, or one with no owner, is "not found" like a missing one."""
        item = self._repo.get(camera_id, event_id)
        if item is None or item.owner_id is None or item.owner_id != owner_id:
            raise ApiError(404, "evidence_not_found", "Evidence not found (it may still be uploading).")
        return item
