# Handgun in the hand: comparing models

**State on 2026-12-30, 20:35 (laptop time): NOT FINISHED.** The thresholds are locked and the one run over the final test set is
going on the office laptop. There is no final result yet and no recommendation. Nothing is pushed by this work itself, nothing
is deployed, production and staging still run ECE Connect T1 unchanged.

Use case, pass marks and rules: [CRITERIA.md](CRITERIA.md). They were committed before the test set was opened.

## Done

| Step | Commit |
|---|---|
| Use case, pass marks, choice of the CCTV clips | `d6cb2fd` |
| Licence conflict of the handgun clips written down | `c01fb45` |
| Thresholds and scoring locked, before the test set was run | `3bcd088` |

## Models

| Model | Licence and training data | Decision |
|---|---|---|
| ECE Connect T1 | Apache-2.0 on its page, AGPL in the file (open decision O8), training data unknown | baseline only |
| D-FINE-S and D-FINE-L, Objects365, class "Gun" | Apache-2.0. Trained on Objects365, whose site says "academic purpose only" for the dataset: **owner or lawyer must accept that** | in the final |
| tinylens weapon-detector-base | Apache-2.0, trained on Open Images (CC BY). Its training code link is dead, so the claim is the publisher's | in the final |
| tinylens weapon-detector-small | same | out: not better than base at the chosen thresholds on development data |
| OWLv2 base | Apache-2.0 | out: 23 s a picture on the laptop processor |
| Subh775 and akhil0238 YOLOv8n, APTH, Suhas1805, other YOLO files | MIT or Apache on the page, but made with Ultralytics (AGPL-3.0); for Suhas1805 judged by the form of the file | out: licence |
| Subh775 RF-DETR | MIT, training data not named | out: rule 7 |
| CCTV-Gun (Deformable DETR and others) | code Apache-2.0, but trained partly on a CC BY-NC set | out: licence |

## Development results (used to choose thresholds, NOT the final result)

1,105 photos, 20 marked handguns in video, 0.71 h of video without weapons, 2 checks a second.

| Model | Threshold | False alerts in 0.71 h | Harmless photos that alert | Handguns found, photos | Handguns alerted, video |
|---|---|---|---|---|---|
| ECE Connect T1, as in production | 0.60 | 14 | 9.7% | 64% | 5/20 |
| ECE Connect T1, by the rule | 0.85 | 0 | 0.4% | 27% | 1/20 |
| D-FINE-L | 0.20 | 0 | 4.0% | 93% | 14/20 |
| D-FINE-S | 0.30 | 0 | 2.9% | 65% | 10/20 |
| tinylens-base | 0.75 | 0 | 3.1% | 54% | 7/20 |

Thresholds were chosen on these very numbers, so they flatter every model.

## Still to do

1. Finish the run: `uclm-test` (398 clips), then `meva-test` (40 clips, 3.3 h). About 3 hours on the office laptop.
2. `python compare.py <media>`: the final numbers. Look at every false alert on the CCTV clips.
3. Time per check: laptop processor and graphics, then an estimate for Modal (4 cores and a T4 are already in the live container;
   Connect T1 took 42 to 49 ms there on the processor). A real Modal measurement costs money: ask the owner.
4. Report. If no model passes all marks: a data-collection and training plan (first draft in [../weapons/README.md](../weapons/README.md)).
5. Update `docs/status.md`.

**Do not** change a threshold, a model or `CRITERIA.md` after seeing final numbers. Do not deploy a new model. Do not use the
handgun clips for training: their licence is contradictory (see CRITERIA.md).

## Continue on another computer

The footage, models and kept boxes are not in Git (public repository). Either copy
`weapon-eval-media\handgun-boxes` (about 30 MB, no pictures in it) from the office laptop, or make it again; the locked
settings give the same result:

```
uv venv eval-env --python 3.12
uv pip install --python eval-env openvino tokenizers opencv-python-headless numpy httpx pydantic
python fetch_models.py <media> --clips        # 2.5 GB
python fetch_meva.py <media> test             # 5 GB
python run.py <media> uclm-test --models connect-t1,tinylens-base,dfine-o365-s,dfine-o365-l
python run.py <media> meva-test --models connect-t1,tinylens-base,dfine-o365-s,dfine-o365-l
python compare.py <media>
```

Needs ffmpeg and curl. `run.py` continues where it stopped. It uses Intel graphics through OpenVINO; without them set
`DEVICE = "CPU"` in `models.py` (same boxes, about five times slower). To score copied boxes, the clips' `label.json` files are needed too
(`fetch_models.py --clips`).
