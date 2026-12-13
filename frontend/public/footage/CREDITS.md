# Footage credits

The five clips in this folder are taken from "Multiview Extended Video with Activities" (MEVA) by Kitware Inc. and the
Intelligence Advanced Research Projects Activity (IARPA), https://mevadata.org, licensed under
Creative Commons Attribution 4.0 International (https://creativecommons.org/licenses/by/4.0/).
The recordings were staged with participants who agreed to take part.

Changes: cut to 30 seconds, resized to 1280x720 at 24 fps, light noise reduction, one-second cross-fade so each clip loops.

| File | Source recording (drops-123-r13) | Starts at |
|---|---|---|
| loading-dock | 2018-03-07.17-30-07.17-35-07.hospital.G301.r13.avi | 103 s |
| east-corridor | 2018-03-11.11-35-00.11-40-02.school.G423.r13.avi | 7 s |
| staff-parking | 2018-03-07.17-00-06.17-05-06.school.G424.r13.avi | 9 s |
| main-lobby | 2018-03-11.16-20-00.16-25-00.school.G421.r13.avi | 7 s |
| south-entrance | 2018-03-11.16-35-01.16-40-01.school.G420.r13.avi | 205 s |

`*.json` holds person boxes for each clip: `frames[i]` is the list of `[track, x, y, width, height, confidence]` at
`i / fps` seconds, in fractions of the picture. They are results of the project's detector (YOLO26s, ByteTrack), computed
once. The dashboard never sends this footage to the worker or the API, so it cannot create incidents.
