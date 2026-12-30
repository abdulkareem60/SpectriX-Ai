"""The one alert rule of the comparison: the production rule (nigah_worker.pipeline) at 2 checks a second."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from nigah_worker.detection import WeaponDetection  # noqa: E402
from nigah_worker.pipeline import _WeaponOccurrences  # noqa: E402

WEAK = 0.15  # production: a box this far below the threshold keeps an alert going, but starts none


def alerts(row: dict, threshold: float) -> list[tuple[float, float, list[float]]]:
    """(time, score, box) of every alert in one kept video."""
    rule = _WeaponOccurrences(max_missed=2, min_hits=2)
    out = []
    for t, guns in zip(row["t"], row["guns"], strict=True):
        found = [WeaponDetection("gun", tuple(b[1:]), b[0], b[0] < threshold) for b in guns if b[0] >= threshold - WEAK]
        out += [(t, d.score, list(d.box)) for d, _ in rule.update(found)]
    return out
