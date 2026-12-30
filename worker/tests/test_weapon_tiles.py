"""OnnxWeaponDetector with a stand-in model: the tiles cover the picture and their boxes land in the right place."""

import sys
import types

import numpy as np
import pytest

from nigah_worker.detection import OnnxWeaponDetector


class BrightSpotModel:
    """Reports a gun (class 0) around the white pixels it is shown, in the model's own 640x640 coordinates."""

    def __init__(self, *_a, **_k):
        self.runs = 0

    def get_inputs(self):
        return [types.SimpleNamespace(name="images")]

    def get_outputs(self):
        return [types.SimpleNamespace(name="output0")]

    def run(self, _outputs, feed):
        self.runs += 1
        out = np.zeros((1, 8, 8400), np.float32)
        ys, xs = np.nonzero(feed["images"][0, 0] > 0.9)
        if len(xs):
            x1, x2, y1, y2 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
            out[0, :5, 0] = (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1, 0.9
        return [out]


@pytest.fixture
def detector(monkeypatch):
    monkeypatch.setitem(sys.modules, "onnxruntime", types.SimpleNamespace(InferenceSession=BrightSpotModel))
    return lambda **kw: OnnxWeaponDetector("model.onnx", confidence=0.5, **kw)


@pytest.mark.parametrize("width,height", [(1280, 720), (720, 1280), (640, 480), (1920, 1080), (2560, 720)])
def test_tiles_cover_the_whole_picture(width, height):
    covered = np.zeros((height, width), bool)
    for x1, y1, x2, y2 in OnnxWeaponDetector.tile_boxes(width, height):
        assert x2 - x1 == y2 - y1 == min(width, height)
        covered[y1:y2, x1:x2] = True
    assert covered.all()


def test_a_square_picture_needs_no_tiles():
    assert OnnxWeaponDetector.tile_boxes(700, 700) == []


@pytest.mark.parametrize("shape,spot", [((720, 1280, 3), (1100, 300)), ((720, 1280, 3), (620, 500)), ((1280, 720, 3), (300, 1100)),
                                        ((720, 1280, 3), (20, 20))])
@pytest.mark.parametrize("tiles", [False, True])
def test_one_weapon_is_one_box_in_picture_coordinates(detector, shape, spot, tiles):
    image = np.zeros(shape, np.uint8)
    x, y = spot
    image[y:y + 60, x:x + 80] = 255
    det = detector(tiles=tiles)
    found = det.update(image)
    assert [d.weapon_class for d in found] == ["gun"]
    assert found[0].box == pytest.approx((x, y, x + 80, y + 60), abs=3)
    assert det._session.runs == (4 if tiles else 1)


def test_nothing_in_the_picture_is_no_detection(detector):
    assert detector(tiles=True).update(np.zeros((720, 1280, 3), np.uint8)) == []


def test_boxes_between_weak_and_alert_confidence_are_marked_weak(monkeypatch):
    monkeypatch.setitem(sys.modules, "onnxruntime", types.SimpleNamespace(InferenceSession=BrightSpotModel))
    image = np.zeros((720, 1280, 3), np.uint8)
    image[300:360, 600:680] = 255  # the stand-in model scores 0.9
    assert [d.weak for d in OnnxWeaponDetector("m", confidence=0.8, weak_confidence=0.7).update(image)] == [False]
    assert [d.weak for d in OnnxWeaponDetector("m", confidence=0.95, weak_confidence=0.7).update(image)] == [True]
    assert OnnxWeaponDetector("m", confidence=0.95).update(image) == []
    with pytest.raises(ValueError):
        OnnxWeaponDetector("m", confidence=0.6, weak_confidence=0.7)
