"""Is there anything to see? A camera can keep sending pictures that show nothing useful.

frozen:  almost nothing changes for `FROZEN_SECONDS`, not even the noise that a live sensor always has. "Almost",
         because a video codec keeps refining a picture that stands still, and redraws it now and then: so the median
         change counts, not every change. Measured through VP8 (docs/proof-drill.md).
dark:    almost black, so nobody could be detected.
covered: bright enough but without any detail: a hand, tape or cloth over the lens.

Dark and covered must last `BLIND_SECONDS`, so somebody walking close to the lens is not an alarm. A camera that was
turned to look at something else is NOT found here.
"""

from collections import deque
from statistics import median

import cv2
import numpy as np

FROZEN_SECONDS = 20.0
FROZEN_CHANGE = 0.005  # median change between two looks, in grey levels (0-255) averaged over the picture
BLIND_SECONDS = 5.0
DARK_MEAN, DARK_SPREAD = 7.5, 6.0  # grey levels, 0-255; in our clips people were still found at 10
FLAT_DETAIL = 3.0  # mean edge strength (Sobel) of the small grey copy
CHECK_EVERY = 0.5


class PictureCheck:
    def __init__(self) -> None:
        self._last: np.ndarray | None = None
        self._changes: deque[float] = deque(maxlen=round(FROZEN_SECONDS / CHECK_EVERY))
        self._next = 0.0
        self._blind: tuple[str, float] | None = None  # (what, since)
        self.problem: str | None = None

    def update(self, image: np.ndarray, now: float) -> str | None:
        """Called for every frame; looks at about two a second. `now` in seconds."""
        if now < self._next:
            return self.problem
        self._next = now + CHECK_EVERY
        sample = image[::3, ::3].copy()  # real pixels, not an average: averaging would hide sensor noise
        if self._last is None or self._last.shape != sample.shape:
            self._changes.clear()
        else:
            self._changes.append(float(cv2.absdiff(self._last, sample).mean()))
        self._last = sample
        what = blind(image)
        self._blind = None if what is None else self._blind if self._blind and self._blind[0] == what else (what, now)
        if self._blind and now - self._blind[1] >= BLIND_SECONDS:
            self.problem = self._blind[0]  # first: it says more than "frozen", which a covered lens often is as well
        elif len(self._changes) == self._changes.maxlen and median(self._changes) < FROZEN_CHANGE:
            self.problem = "frozen"
        else:
            self.problem = None
        return self.problem


def blind(image: np.ndarray) -> str | None:
    grey = cv2.cvtColor(cv2.resize(image, (160, 90), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    if grey.mean() < DARK_MEAN and grey.std() < DARK_SPREAD:
        return "dark"
    smooth = cv2.GaussianBlur(grey, (5, 5), 0).astype(np.float32)
    detail = np.hypot(cv2.Sobel(smooth, cv2.CV_32F, 1, 0) / 4, cv2.Sobel(smooth, cv2.CV_32F, 0, 1) / 4)
    return "covered" if np.percentile(detail, 95) < FLAT_DETAIL else None
