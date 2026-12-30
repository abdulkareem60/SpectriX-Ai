# Weapon detection: evaluation set and tools

Started 2026-12-30. No media, weights or model output is in Git: only addresses, labels, code and results.

## Chosen before the final set was opened (2026-12-30)

Setting under test: **second look**. Every box the model gives for the whole picture from 0.20 up (best 3) is enlarged at
2, 3 and 4 times its size and checked again; the mean of the three scores must reach **0.60** (today: whole picture only,
0.60). Two checks in a row, about 5 checks a second, a weapon gone for 1 second is a new one. Compared once with today's
setting on the final set; no setting is changed afterwards.
