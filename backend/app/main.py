"""FastAPI application factory. Run with: uvicorn app.main:app --reload (from backend/)."""

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api.routes import health_router, v1
from .config import get_settings
from .dependencies import get_push_sender, response_service_for
from .errors import install_error_handlers

log = logging.getLogger(__name__)


@contextlib.asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Runs the response timer (services/response.py) for as long as the server runs."""

    async def timer() -> None:
        while True:
            try:
                await asyncio.to_thread(lambda: response_service_for(get_settings()).tick())
            except Exception:  # the timer must outlive anything that goes wrong in one round
                log.exception("the response timer failed; trying again")
            await asyncio.sleep(1)

    task = asyncio.create_task(timer())
    try:
        yield
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


def create_app() -> FastAPI:
    settings = get_settings()
    settings.camera_live_url_map()  # fail at start-up, not on the first request, if CAMERA_LIVE_URLS is malformed
    get_push_sender(settings)  # the same for VAPID_PRIVATE_KEY
    app = FastAPI(
        title="SpectriX Ai API",
        version="0.1.0",
        description="Incident API for the SpectriX Ai first milestone. Times are UTC; clients display Asia/Karachi (PKT).",
        docs_url=None if settings.app_env == "production" else "/docs",
        redoc_url=None,
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list(),
        allow_methods=["GET", "POST", "PUT"],  # the live stream (GET /v1/stream) is a plain GET
        allow_headers=["Authorization", "Content-Type", "X-Browser-Proof"],
        # Let the dashboard read the camera preview's freshness headers.
        expose_headers=["X-Preview-Age-Seconds", "X-Captured-At", "X-Camera-Id"],
    )
    install_error_handlers(app)
    app.include_router(health_router)
    app.include_router(v1)
    return app


app = create_app()
