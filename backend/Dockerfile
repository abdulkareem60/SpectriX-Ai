# SpectriX Ai API (FastAPI) for the shared staging host (Render Free) and any other container host.
# Build from the backend/ folder:  docker build -t spectrix-api backend
# Python must match backend/pyproject.toml (>=3.14,<3.15).
FROM python:3.14-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Runtime dependencies only (requirements.txt), installed before the code so rebuilds stay fast.
COPY requirements.txt ./
RUN pip install -r requirements.txt

COPY app ./app
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Run as a normal user, not root.
RUN useradd --system --uid 10001 --no-create-home appuser \
    && chmod 0555 /usr/local/bin/docker-entrypoint.sh
USER appuser

# Render sets PORT (10000 by default). The entrypoint uses it, falling back to 8000.
EXPOSE 10000
ENTRYPOINT ["docker-entrypoint.sh"]
