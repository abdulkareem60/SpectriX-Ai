# Proof drill and picture check: specification

## Problem

"Camera online" does not mean "an alert will reach a person". Each step can fail while every other step looks healthy:
the picture is frozen, the lens is covered, no zone is saved, the detector cannot make out a person in this light, the
phone's subscription is dead, nobody is there to answer. Usually this is found out after an incident.

## What other products document

Looked up on 25 Dec 2026, mostly through search summaries; nothing was tested side by side.

- Viakoo checks the path from camera to recorder. Genetec's Camera Integrity Monitor and Hikvision's video quality
  diagnosis look for tampering or bad pictures. HikCentral escalates an alarm that nobody handles.
- We found no product that documents an automatic test of the whole chain, from the picture through the detector, the
  rule and the phone to a person's answer. "Not found" is not proof that none exists. The usual method is a person
  walking through the scene (a walk test).

## Requirements and acceptance criteria

| # | Requirement | Accepted when |
|---|---|---|
| P1 | A frozen, dark or covered picture is an alert, although frames still arrive | Raised within 30 s; no alert in 60 s of a static but real scene |
| P2 | It ends by itself when the picture is good again | Status returns to "active" and the escalation stops |
| D1 | One press tests: camera, picture, detector and zone rule, alert stored, phone, person | Each has its own result and time |
| D2 | The detector step uses the camera's newest real picture, the saved zones, and the same model and rule as real alerts | A test person drawn into the picture is found, or the step fails |
| D3 | A drill never disturbs real detection | It uses a copy of the picture and its own rule; live tracks and incidents do not change |
| D4 | A failure names the first broken step in plain words | Each fault that the test injects is named correctly |
| D5 | "Phone" passes only when a device reports that it showed the notification | Acceptance by the push service is not enough |
| D6 | A drill is always labelled as a drill, and no report counts it as an entry | Title, notification, list, entry count, analytics and report checked |
| D7 | A restart, or a worker that knows nothing about drills, cannot leave a drill hanging or make it pass | It fails at "detector" after 20 s |

## How it works

`POST /v1/drills` makes an incident of type `drill` with six `checks`. The answer to the worker's next preview upload
carries `X-Drill: <id>`, so the worker needs no new connection. The worker draws a test person into the zone on a copy
of the picture, runs the detector and the zone rule, and posts the result to `/v1/worker/drills/{id}`. If the person was
found, the incident goes through the ordinary response loop. The notification carries a one-time receipt that the
device's service worker sends back once it has shown the notification.

A person can answer in the app before their phone has reported. The API stores the phone as "failed" and corrects it when
the report arrives; the dashboard therefore waits up to 10 seconds before it calls the phone a broken link.

## How "frozen" is recognised

A frozen picture is not pixel-identical once a video codec has touched it: VP8 keeps refining a still picture and redraws
it now and then. We compared a frozen picture with a still scene that has sensor noise, both through VP8 (1280x720, 4
pictures a second, 60 s each, the noise added by us):

| Median change between two looks, second to last 10 s windows (grey levels) | 300 kbit/s | 1500 kbit/s |
|---|---|---|
| Frozen picture | 0.000-0.001 | 0.000 |
| Still scene, very little noise (0.5) | 0.007-0.416 | 0.346-0.381 |
| Still scene, little noise (1) | 0.074-0.374 | 0.856-0.902 |

So the limit is 0.005 over 20 seconds. With it the frozen picture was found 20 to 23 s after the start (about 13 s when the
camera had been working, because half of the window is enough) and none of the nine still
scenes raised an alarm in 60 s. The margin at low bitrate and very low noise is small (0.007), so a camera with strong
noise reduction can still raise a false "frozen" alarm. Test each camera model before relying on it.

## What a pass does not prove

- The test person is drawn, stands in one place, and is not in motion. Passing is not a detection rate.
- "Shown" is not "seen". Only the person's answer shows that.
- The drawn person is much easier than a real one: in our darkest test the drill passed 5 of 5 times while the detector
  found only 7 of 14 real people. A pass means "the detector runs and the chain works", not "it sees well in the dark".
- It is true for the moment of the drill, so the screen always shows its age and stops calling it proof after 24 hours.
- It does not test recording: SpectriX stores snapshots, not video.
