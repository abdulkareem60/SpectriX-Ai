# Phase 0 trial: browser camera -> LiveKit -> one Modal GPU

Isolated from staging: nothing here is imported by the website, API or worker, and nothing is committed.
It reads `nigah_worker` from `spectrix-staging` and changes nothing there. Heavy files and raw results are in `H:/spectrix-phase0`.

| File | Purpose |
|---|---|
| `cloud_worker.py` | One worker for all cameras. Reuses `run_pipeline`, ByteTrack settings, the zone rule and `build_event` |
| `session.py`, `test_session.py` | Shared Start/Stop, 60 min session, 2 min without a camera, 3 h per day |
| `web/` | Camera and viewer page. `align.js` matches boxes to the exact picture on screen. Build: `sh web/build.sh` |
| `app.py` | Trial service on Modal (page, join passes, GPU worker). Needs the Modal secret `custom-secret` |
| `lab.py`, `lab_tests.py`, `browser_tests.py`, `bot.py` | Tests with recorded clips, in a private Modal container |

Run a lab test: `sh run.sh run lab.py --plan accuracy` (also `capacity`, `soak4`, `browser`, `full`, `lifecycle`). Each uses Modal credit.

Decisions from testing
- Boxes are matched by capture time, not frame number: with two video sizes the browser numbers each copy separately.
- A camera counts as live only while real pictures arrive. LiveKit keeps the stream of a vanished device open.
- Alerts use the worker's clock. A device's clock is used only to match boxes to pictures.
