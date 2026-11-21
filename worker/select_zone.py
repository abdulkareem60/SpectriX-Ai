import cv2
import json
import re
from pathlib import Path

video = cv2.VideoCapture("samples/vtest.avi")
ok, frame = video.read()
video.release()
if not ok:
    raise SystemExit("Could not open samples/vtest.avi")

points = []

def click(event, x, y, flags, userdata):
    if event == cv2.EVENT_LBUTTONDOWN:
        points.append((x, y))

window = "Click corners | Enter: save | Backspace: undo | Esc: cancel"
cv2.namedWindow(window)
cv2.setMouseCallback(window, click)

while True:
    preview = frame.copy()
    for i, point in enumerate(points):
        cv2.circle(preview, point, 4, (0, 0, 255), -1)
        if i:
            cv2.line(preview, points[i - 1], point, (0, 0, 255), 2)
    if len(points) >= 3:
        cv2.line(preview, points[-1], points[0], (0, 0, 255), 2)
    cv2.imshow(window, preview)
    key = cv2.waitKey(20) & 255
    if key == 27:
        cv2.destroyAllWindows()
        raise SystemExit("Cancelled")
    if key == 8 and points:
        points.pop()
    if key in (10, 13) and len(points) >= 3:
        break

cv2.destroyAllWindows()
h, w = frame.shape[:2]
coords = [[round(x / w, 6), round(y / h, 6)] for x, y in points]
config = Path("config/worker.example.toml").read_text(encoding="utf-8")
config, changed = re.subn(
    r"(?m)^([ \t]*points[ \t]*=[ \t]*)\[\s*(?:\[[^\[\]]*\]\s*,?\s*)+\]",
    lambda match: match.group(1) + json.dumps(coords),
    config,
    count=1,
)
if not changed:
    raise SystemExit("Could not find the sample zone points in the TOML")
out = Path("runtime/zone-practical.toml")
out.parent.mkdir(exist_ok=True)
out.write_text(config, encoding="utf-8")
print(f"Saved {out}")