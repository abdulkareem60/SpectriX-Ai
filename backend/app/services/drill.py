"""What a proof drill records (docs/proof-drill.md). Pure functions; services/response.py runs the drill."""

from datetime import datetime

from ..schemas.incidents import CheckName, CheckState, DrillCheck, Incident

ORDER: tuple[CheckName, ...] = ("camera", "picture", "detector", "alert", "phone", "person")
DETECTOR_SECONDS = 20  # the worker asks about once a second; a worker that knows no drills never answers

PICTURE_PROBLEMS = {
    "frozen": "The picture is frozen: the camera keeps sending the same image.",
    "dark": "The picture is black.",
    "covered": "The lens looks covered: the picture shows no detail.",
}


def new_checks() -> list[DrillCheck]:
    return [DrillCheck(name=n) for n in ORDER]


def settle(checks: list[DrillCheck], name: CheckName, state: CheckState, ms: float | None = None, detail: str | None = None) -> list[DrillCheck]:
    return [DrillCheck(name=name, state=state, ms=None if ms is None else max(0, round(ms)), detail=detail) if c.name == name else c for c in checks]


def state_of(checks: list[DrillCheck], name: CheckName) -> CheckState:
    return next((c.state for c in checks if c.name == name), "pending")


def ms_between(start: datetime | None, end: datetime) -> float | None:
    return None if start is None else (end - start).total_seconds() * 1000


def finished(checks: list[DrillCheck], now: datetime, label: str | None = None) -> dict:
    """The incident's fields once the drill is over. Steps that were never reached are "skipped", not "failed"."""
    done = [c if c.state != "pending" else c.model_copy(update={"state": "skipped"}) for c in checks]
    return {"checks": done, "status": "acknowledged", "resolved_at": now, "resolved_by_label": label, "escalate_at": None}


def answered(incident: Incident, now: datetime, label: str | None) -> dict:
    """Somebody answered: the last step. A phone that has not reported by now may still do so (see `delivered`)."""
    stored = next((t.at for t in incident.timeline if t.kind == "notified"), None) or incident.created_at
    checks = settle(incident.checks, "person", "passed", ms_between(stored, now), f"Answered by {label}" if label else None)
    if state_of(checks, "phone") == "pending":
        checks = settle(checks, "phone", "failed", detail="No device reported showing the notification.")
    return finished(checks, now, label)
