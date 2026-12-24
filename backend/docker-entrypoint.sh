#!/bin/sh
# Container start-up for the SpectriX Ai API.
#
# Hosts such as Render keep secrets as environment variables, but Google's libraries want a key FILE.
# If GCP_SERVICE_ACCOUNT_JSON holds the service-account key, write it to a private temp file and point
# GOOGLE_APPLICATION_CREDENTIALS at it. The variable holding the key itself is then removed from the
# environment of the API process. Never print the key.
set -eu

if [ -n "${GCP_SERVICE_ACCOUNT_JSON:-}" ]; then
  umask 077
  key_file="${TMPDIR:-/tmp}/gcp-service-account.json"
  printf '%s' "$GCP_SERVICE_ACCOUNT_JSON" > "$key_file"
  export GOOGLE_APPLICATION_CREDENTIALS="$key_file"
  unset GCP_SERVICE_ACCOUNT_JSON
fi

# One process on purpose: the latest camera preview frame is kept in this process's memory.
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}"
