#!/bin/sh
# run.sh <modal args>: keeps temporary files off the full C: drive
export TEMP='H:\spectrix-phase0\tmp' TMP='H:\spectrix-phase0\tmp' PYTHONUTF8=1 PYTHONWARNINGS=ignore PYTHONDONTWRITEBYTECODE=1
exec /h/spectrix-phase0/venv/Scripts/python -m modal "$@"
