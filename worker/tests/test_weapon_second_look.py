"""The second look: what the whole picture proposes counts only when the enlarged pictures agree."""

import sys
import types

import numpy as np
import pytest

from nigah_worker.detection import OnnxWeaponDetector

GUN, KNIFE = 0, 3


class ScriptedModel:
    """Finds white blocks in the picture it is shown and scores each run from a list: whole picture first, then zooms."""

    script: list[tuple[int, float]] = []

    def __init__(self, *_a, **_k):
        self.runs = 0

    def get_inputs(self):
        return [types.SimpleNamespace(name="images")]

    def get_outputs(self):
        return [types.SimpleNamespace(name="output0")]

    def run(self, _outputs, feed):
        cls, score = self.script[min(self.runs, len(self.script) - 1)]
        self.runs += 1
        out = np.zeros((1, 8, 8400), np.float32)
        ys, xs = np.nonzero(feed["images"][0, 0] > 0.9)
        if len(xs):
            x1, x2, y1, y2 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
            out[0, :4, 0] = (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1
            out[0, 4 + cls, 0] = score
        return [out]


@pytest.fixture
def look(monkeypatch):
    monkeypatch.setitem(sys.modules, "onnxruntime", types.SimpleNamespace(InferenceSession=ScriptedModel))

    def run(*script, spot=(900, 200), shape=(720, 1280, 3), **kw):
        monkeypatch.setattr(ScriptedModel, "script", list(script))
        image = np.zeros(shape, np.uint8)
        if spot:
            image[spot[1]:spot[1] + 60, spot[0]:spot[0] + 90] = 255
        detector = OnnxWeaponDetector("m.onnx", confidence=0.6, weak_confidence=0.45, second_look=True, **kw)
        return detector.update(image), detector._session.runs
    return run


def test_an_unsure_pistol_counts_when_it_gets_clearer_enlarged(look):
    # the M9 missed on staging: about 0.3 in the whole picture, 0.7 to 0.8 enlarged
    found, runs = look((GUN, 0.3), (GUN, 0.78), (GUN, 0.75), (GUN, 0.7))
    assert [(d.weapon_class, round(d.score, 2), d.weak) for d in found] == [("gun", 0.74, False)]
    assert found[0].box == pytest.approx((900, 200, 990, 260), abs=3)  # in pixels of the whole picture
    assert runs == 4


def test_a_sure_box_that_does_not_hold_enlarged_is_dropped(look):
    assert look((KNIFE, 0.8), (KNIFE, 0.5), (KNIFE, 0.05), (KNIFE, 0.0))[0] == []


def test_the_enlarged_pictures_decide_between_gun_and_knife(look):
    assert [d.weak for d in look((KNIFE, 0.6), (GUN, 0.8), (GUN, 0.8), (KNIFE, 0.7))[0]] == [True]  # they disagree: no alert
    assert [d.weapon_class for d in look((KNIFE, 0.6), (GUN, 0.8), (GUN, 0.8), (GUN, 0.7))[0]] == ["gun"]


def test_between_weak_and_alert_confidence_is_weak(look):
    assert [d.weak for d in look((GUN, 0.5), (GUN, 0.5))[0]] == [True]


def test_no_proposal_costs_no_extra_run(look):
    assert look((GUN, 0.9), spot=None) == ([], 1)
    assert look((GUN, 0.15), (GUN, 0.9)) == ([], 1)


def test_two_weapons_stay_two(monkeypatch):
    class TwoGuns(ScriptedModel):
        def run(self, _outputs, feed):
            self.runs += 1
            out = np.zeros((1, 8, 8400), np.float32)
            white = feed["images"][0, 0] > 0.9
            columns = np.nonzero(white.any(axis=0))[0]
            for n, part in enumerate(np.split(columns, np.nonzero(np.diff(columns) > 1)[0] + 1) if len(columns) else []):
                rows = np.nonzero(white[:, part].any(axis=1))[0]
                out[0, :5, n] = part.mean() + 0.5, rows.mean() + 0.5, len(part), len(rows), 0.8
            return [out]
    monkeypatch.setitem(sys.modules, "onnxruntime", types.SimpleNamespace(InferenceSession=TwoGuns))
    image = np.zeros((720, 1280, 3), np.uint8)
    image[300:360, 500:590] = image[300:360, 640:730] = 255  # side by side, both inside each other's enlarged picture
    found = OnnxWeaponDetector("m.onnx", confidence=0.6, second_look=True).update(image)
    assert sorted(round(d.box[0], -1) for d in found) == [500, 640]


@pytest.mark.parametrize("box", [(0, 0, 40, 30), (1240, 690, 1280, 720), (600, 300, 700, 380), (0, 0, 1280, 720), (5, 100, 25, 700)])
@pytest.mark.parametrize("zoom", OnnxWeaponDetector.ZOOMS)
def test_the_enlarged_part_stays_in_the_picture_and_holds_the_box(box, zoom):
    x1, y1, x2, y2 = OnnxWeaponDetector.zoom_square(box, 1280, 720, zoom)
    assert 0 <= x1 <= box[0] + 1 and 0 <= y1 <= box[1] + 1 and box[2] - 1 <= x2 <= 1280 and box[3] - 1 <= y2 <= 720


def test_tiles_and_second_look_are_never_both_on(monkeypatch):
    with pytest.raises(ValueError):
        OnnxWeaponDetector("m.onnx", tiles=True, second_look=True)
