#!/bin/sh
# run.sh <modal args>, from the repository root, e.g.  sh live/run.sh deploy live/app.py
# MODAL_PYTHON: a Python that has the `modal` package (default: python).
# SPECTRIX_YOLO_WEIGHTS: the YOLO .pt file shipped to the GPU (default: worker/models/yolo26s.pt).
export PYTHONUTF8=1 PYTHONWARNINGS=ignore PYTHONDONTWRITEBYTECODE=1
exec "${MODAL_PYTHON:-python}" -m modal "$@"
