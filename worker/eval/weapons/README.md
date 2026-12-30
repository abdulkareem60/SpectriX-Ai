# Weapon detection: evaluation set, tools and results

Measured 2026-12-30 on a laptop CPU. No media, weights or model output is in Git: only addresses, labels, code and results.
**No real camera and no real CCTV footage with weapons was available.** The model's own training data is unknown, so some
public pictures may have been in it; the absolute numbers can be too good, the comparisons are not affected.

## Result in short

| | Today: whole picture, 0.60 | Second look (option, **off**) |
|---|---|---|
| **Final set** (opened once, after the setting was fixed in commit `5855c21`) | | |
| Guns found, photos | 33/48 = 69% (55-80) | 31/48 = 65% (50-77) |
| Knives found, photos | 135/448 = 30% (26-35) | 148/448 = 33% (29-38) |
| Precision, gun / knife | 45% / 95% | 41% / 94% |
| Harmless photos that alert | 37/227 = 16% (12-22) | 46/227 = 20% (16-26) |
| Weapons alerted, video | 3/8 | 4/8 |
| False alerts, 4.1 min of weapon-free video | 0 | 0 |
| Duplicate alerts | 0 | 0 |
| Delay after the weapon appears, median / longest | 1.4 / 2.0 s | 1.7 / 2.4 s |
| **Tuning set** (settings were chosen on it) | | |
| Guns / knives found, photos | 61% / 15% | 68% / 15% |
| Harmless photos that alert | 7% | 6% |
| Weapons alerted, video | 3/12 | 7/12 |
| Wrong class at the right place | 3 | 1 |
| False alerts, 3.7 min weapon-free | 4 | 3 |

(95% intervals in brackets.) The gain on the tuning set did **not** repeat on the final photos: none of the differences there
is significant (paired sign test p = 0.51 guns, 0.20 knives, 0.22 harmless). So nothing that runs today was changed.

## The two known failures

**M9 missed on staging: lost by shrinking, not by the camera path.** The model sees 640x640; the pistol is then about 65 px.
Its score for the same nine moments:

| Stage | Score of the pistol |
|---|---|
| Original file, whole 1080x1920 picture | 0.00-0.48 |
| Test film, 1280x720 | 0.06-0.45 |
| After VP8 at the live 1.7 Mbit/s | 0.05-0.40 |
| VP8 640x360 layer / 320x180 layer | 0.06-0.24 / 0.00-0.02 |
| Test film, 480 px square around the pistol enlarged | **0.73-0.81** (8 of 9; 0.00 once) |

The class filter, NMS and the alert rule drop nothing: the raw score is too low, no other class hides it. Mirroring,
brightness and grey do not help. With the second look this pistol alerts 1.4 s into its scene; the false knife at 51.6 s goes.
A camera that falls to the 320x180 layer cannot detect weapons at all.

**False knife: two different things.** (1) At the target post the box also holds a real pistol: right place, wrong class; the
enlarged pictures correct it. (2) The yellow and blue title graphic (0.78 over the whole picture, 7 frames) is a plain model
error. A box as large as the picture cannot be enlarged, so the second look does **not** remove it.

## What was compared (tuning set)

| Setting | Weapons alerted, video (12) | False alerts, video | Guns, photos | Harmless photos |
|---|---|---|---|---|
| Whole picture 0.60 (today) | 3 | 4 | 61% | 7% |
| Whole picture 0.50 | 5 | 5 * | 71% | 12% |
| Whole picture 0.50, 3 checks | 3 | 3 * | 71% | 12% |
| Whole picture 0.70 | 3 | 2 * | 50% | 3% |
| + tiles at 0.60 / 0.70 / 0.75 | 6 / 5 / 4 | 21 / 13 / 9 * | 76 / 71 / 68% | 15 / 11 / 7% |
| + a crop per person (1.2x) at 0.60 / 0.70 / 0.75 | 6 / 5 / 3 | 33 / 21 / 17 * | 66 / 64 / 64% | 11 / 9 / 8% |
| Second look, mean 0.60 | 7 | 3 | 68% | 6% |
| Second look, mean 0.65 / 0.70 | 6 / 5 | 2 / 0 | 67 / 62% | 4 / 4% |

\* without the two MEVA clips G506 and G329 (1 minute), which were finished later. Tiles and person crops find more pistols but
raise 2 to 8 times the false alerts on ordinary CCTV, so they stay off. More confirming checks lose as many weapons as false alerts.

## Remaining failures (final set)

- **Phones, wallets and cards in the hand are called "gun"**: phone 13 of 48 photos, wallet 17 of 47 (second look 11 and 20).
- **Knives**: 7 of 10 missed, also large ones (63 of 319 found above 160 px in both sets together), so size is not the reason.
- Pistols and revolvers in the black and white film: 0 of 4 found, also a close one. Guns pointing at the camera: missed.

## Cost

One model run took 42-49 ms on the Modal container that runs staging (seen 2026-12-30). The second look needs 3.2 runs per
check on MEVA video and at most 10. **Estimate:** about 0.15 s, at most 0.45 s per check. **Not measured on Modal**: that needs a deploy
and GPU time. Person tracking and zone alerts do not wait for weapon checks (own thread, newest frame only).

## Is fine-tuning needed? Yes

No setting removes the failures above: they are what the model has learned. The publisher offers only `model.onnx`, no
trainable weights, so this means training a new detector. Proposal, nothing started:

| Need | Proposal (estimates) |
|---|---|
| Pictures | 3,000+ guns and 3,000+ knives in hand, 3,000+ phones, wallets, tools, bottles in hand labelled as harmless, 5,000+ frames without any; at least a third from our own cameras: day, night/IR, far, half hidden, several people |
| Final test | New footage from cameras never trained on, at least 50 weapon scenes and 10 hours without weapons. The final set here is used up: never tune on it or choose with it again |
| Labels | One tight box per weapon, blind second check of 10%; split by camera and recording session, never by frame |
| Rights | Own staged recordings with written consent and safe props are cleanest. Open Images CC BY 2.0; SOHAS CC BY-SA 4.0 and only the staged pictures; the Seville CCTV gun set is CC BY-NC: needs the authors' permission |
| Licence of the tool | Ultralytics YOLO is AGPL-3.0 (open decision O8); decide that, or an Apache-2.0 detector, first |
| Compute | One 16-24 GB GPU for some hours per run, several runs; measure one short run before giving a price |
| Accept when | On the new final test: 80%+ of weapon scenes alert, phones and wallets under 2%, less than 1 false alert per camera per day, no duplicates, under 0.2 s per check |

## Evaluation set

`photos.json` (1,105 photos) and `videos.json` (addresses, SHA-256, parts, hand-made marks for every weapon).

| | Tuning | Final |
|---|---|---|
| Photos | 256 Open Images V7 *test*, 218 SOHAS camera photos | 183 Open Images V7 *validation*, 448 SOHAS fixed-camera pictures (four kinds of light) |
| Weapon video | M9 qualification (12 weapons) | Rifles indoors (4 scenes), revolver film of 1961 (4 weapons) |
| Weapon-free video | 5 MEVA cameras and 2 website loops, 2 more MEVA cameras | 5 other MEVA cameras, a bar scene |

Split by source and recording session. Limits: some of the same men appear in SOHAS photos of both sets; few guns in the
final photos (48); SOHAS also holds stock photos and YouTube frames, left out because their rights are unclear.

## Run it again

```
python fetch.py <media>                                     # about 1 GB
python infer.py <media> --weapon model.onnx --split tuning --views full,z --out <media>/boxes
python score.py <media> <media>/boxes --split tuning -v --set "now=full:.6" --set "second look=zmean:.6;first=.2;looks=3"
```

`--person yolo26s.onnx` is needed only for the person crops (`--views p1.2`); it is `yolo26s.pt` exported by Ultralytics
(opset 17, 640). `infer.py` continues where it stopped. To choose the photos again (`select_photos.py`): Open Images boxes
(`https://storage.googleapis.com/openimages/v5/{test,validation}-annotations-bbox.csv`) and class names, and GitHub's file list
`https://api.github.com/repos/ari-dasci/OD-WeaponDetection/git/trees/master?recursive=1`.

Turn the second look on for a staging test: `SPECTRIX_WEAPON_SECOND_LOOK=on` with the other weapon settings at a Modal
deploy. It then checks every 6th analysed frame and starts a new incident after 5 checks without the weapon, as measured here.
