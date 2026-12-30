# Handgun in the hand: use case, pass marks and test rules

Written 2026-12-30, before any model was run on, or any picture was looked at in, the test set below.
Changing this file after the test was opened makes the result invalid; corrections go into the report, not here.

## Use case

**One fixed camera, 1280x720 or better, in daylight or normal room light. A person openly holds a pistol or revolver in the
hand for at least one second, and the handgun is at least 24 pixels long in the 1280x720 picture. SpectriX alerts a guard,
who looks at the snapshot and decides.**

Not covered, and not promised: knives, long guns, holstered or hidden weapons, night/infrared, moving cameras, telling a
real gun from a replica, any action without a person checking.

## Pass marks (all must be met)

| # | What | Pass mark |
|---|---|---|
| 1 | Handgun clips that raise an alert on the handgun | at least 80%, and the 95% lower bound at least 70% |
| 2 | Delay from the first visible handgun to the alert, over the alerted clips | median at most 2 s, 90% within 5 s |
| 3 | False alerts on ordinary CCTV without weapons | at most 0.5 per camera-hour, and the one-sided 95% upper bound at most 1.0 |
| 4 | Clips of the same staging without a gun (empty hands, other objects) that alert | at most 5% |
| 5 | Repeated alerts for one handgun in one clip | at most 1 in 20 handgun clips |
| 6 | Time per check on the server that runs it | at most 100 ms (95th percentile); measured here on one laptop next to the baseline, on Modal only for a model that passes 1 to 5 |
| 7 | Licence | weights, code and base model allow commercial use without publishing our source; training data named |

Passing here only earns a staging trial. Real use needs more: at most 1 false alert per camera **per day** and 80% on
footage from the customer's own cameras. A few hours of video cannot prove a rate that low.

## Test set (untouched)

| Part | Source | Use |
|---|---|---|
| Handgun and no-gun clips | *Action recognition and object detection dataset for firearm-related actions*, Univ. of Castilla-La Mancha, doi 10.17632/bbzpxhd22j.2, CC BY 4.0. **All** clips of the classes Handgun and No_Gun | marks 1, 2, 4, 5 |
| Its long-gun clips | same | reported only |
| Ordinary CCTV | MEVA, CC BY 4.0: 40 five-minute clips (3.3 h), 4 from each of 10 cameras never used in this project, drawn by `pick_meva.py` with a fixed seed | mark 3 |

An alert on ordinary CCTV that turns out to show a real gun is taken out after looking at it, for every model alike.

## Rules

1. Development data = everything used in this project before today (both sets of `../weapons`, now all "used"), plus one
   five-minute clip from each of the 7 MEVA cameras already used. Only this data may choose models and thresholds.
2. The same alert rule for every model: 2 checks a second; an alert after 2 checks that see the gun, production tracking
   (`nigah_worker.pipeline`), an incident ends after 1 s without it.
3. One threshold per model, chosen on development data by one rule: the lowest of 0.05, 0.10 ... 0.95 that gives no more than
   1 false alert on the development CCTV and alerts on at most 5% of harmless photos. If none does, the one with the fewest false alerts.
4. The baseline (ECE Connect T1) runs as it is in production, 0.60, and also with a threshold chosen by rule 3.
5. Thresholds are committed before the test set is run. The test set is run once per model. Nothing is changed after that.
6. A model whose licence fails mark 7 is not run on the test set.

## Notes added before the test was opened (2026-12-30; no picture seen, no model run on it)

- **Licence of the handgun clips is contradictory.** The copy used here (Zenodo 15387426, with the authors' EU project) says
  CC BY 4.0. The first publication (Mendeley Data) and the label files say CC BY-NC 3.0, commercial use only with prior
  permission. So: internal comparison only, never training, nothing passed on, and the authors must confirm in writing
  before the clips are used for anything else.
- The label file of the first clip says 640x480, below the 1280x720 of the use case. Such clips are enlarged into the 1280x720
  picture like any camera picture and count in full; results are also given per camera.
- The clips have few actors (names say P1 to P5) and two cameras (C1, C2). Clips are not independent, so the real uncertainty is
  larger than the 95% bounds say.
- OWLv2 (Apache-2.0) took 23 s per picture on the laptop processor (busy at the time) and is not run on the test set for that reason;
  larger text-prompted models were not tried.
