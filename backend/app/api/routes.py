"""HTTP routes. Thin: validate input, check access, call the service."""

import asyncio
import time
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Body, Depends, Header, Path, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import AwareDatetime

from ..config import Settings, get_settings
from ..dependencies import (
    get_evidence_service,
    get_incident_service,
    get_live_hub,
    get_preview_store,
    get_push_service,
    get_repository,
    get_zone_service,
)
from ..errors import ApiError, error_body
from ..repositories.base import IncidentRepository
from ..schemas.events import EventType, IngestResult, VisionEventV1
from ..schemas.incidents import AcknowledgeRequest, Incident, IncidentFilters, IncidentList, IncidentStatus
from ..schemas.live import DetectionFrame, LiveVideo
from ..schemas.push import PushConfig, PushEndpoint, PushSubscribe
from ..schemas.zones import WorkerZoneList, ZoneList, ZoneV1
from ..security import Principal, require_operator, require_worker, require_zone_editor
from ..services.evidence import EvidenceService, parse_file_name
from ..services.incidents import IncidentService
from ..services.live import LiveHub, sse
from ..services.previews import PreviewStore
from ..services.push import PushService
from ..services.zones import ZoneService

Service = Annotated[IncidentService, Depends(get_incident_service)]
Operator = Annotated[Principal, Depends(require_operator)]
Hub = Annotated[LiveHub, Depends(get_live_hub)]
Push = Annotated[PushService, Depends(get_push_service)]

health_router = APIRouter(tags=["health"])
v1 = APIRouter(prefix="/v1")


@health_router.get("/health")
def health(repo: Annotated[IncidentRepository, Depends(get_repository)]) -> JSONResponse:
    try:
        repo.ping()
    except Exception:
        return JSONResponse(error_body("storage_unavailable", "Storage is not reachable."), status_code=503)
    return JSONResponse({"status": "ok", "storage": "ok"})


@v1.post("/events", tags=["worker"], response_model=IngestResult, status_code=201, dependencies=[Depends(require_worker)],
         responses={200: {"description": "Duplicate or merged event", "model": IngestResult}})
def ingest_event(event: VisionEventV1, response: Response, service: Service, hub: Hub, push: Push, background: BackgroundTasks) -> IngestResult:
    result, incident = service.ingest_with_incident(event)
    if result.outcome != "created":
        response.status_code = 200
    else:
        background.add_task(push.notify_incident, incident)  # after the answer; once per incident, not per event
    if result.outcome != "duplicate":
        # Push to open dashboards right away; they no longer wait for their next incident refresh.
        hub.publish("incident", {"outcome": result.outcome, "event_id": str(event.event_id),
                                 "incident": incident.model_dump(mode="json")})
    return result


@v1.get("/incidents", tags=["incidents"], response_model=IncidentList)
def list_incidents(
    _: Operator,
    service: Service,
    status: IncidentStatus | None = None,
    camera_id: Annotated[str | None, Query(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")] = None,
    event_type: EventType | None = None,
    occurred_from: AwareDatetime | None = Query(default=None, description="RFC 3339 with offset"),
    occurred_to: AwareDatetime | None = Query(default=None, description="RFC 3339 with offset"),
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> IncidentList:
    filters = IncidentFilters(status=status, camera_id=camera_id, event_type=event_type, occurred_from=occurred_from, occurred_to=occurred_to)
    return service.list(filters, limit, cursor)


@v1.get("/incidents/{incident_id}", tags=["incidents"], response_model=Incident)
def get_incident(incident_id: str, _: Operator, service: Service) -> Incident:
    return service.get(incident_id)


@v1.post("/incidents/{incident_id}/acknowledge", tags=["incidents"], response_model=Incident)
def acknowledge_incident(
    incident_id: str,
    principal: Operator,
    service: Service,
    body: Annotated[AcknowledgeRequest | None, Body()] = None,
) -> Incident:
    return service.acknowledge(incident_id, principal.uid, body.note if body else None)


# ---------------------------------------------------------------- zones
CameraId = Annotated[str, Path(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")]
ZoneId = Annotated[str, Path(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")]
ZoneSvc = Annotated[ZoneService, Depends(get_zone_service)]
ZoneEditor = Annotated[Principal, Depends(require_zone_editor)]


@v1.put("/cameras/{camera_id}/zones/{zone_id}", tags=["zones"], response_model=ZoneV1, status_code=201,
        responses={200: {"description": "Zone updated to the next version", "model": ZoneV1},
                   409: {"description": "Version is not the next one (stale edit)"}})
def put_zone(camera_id: CameraId, zone_id: ZoneId, zone: ZoneV1, response: Response, editor: ZoneEditor, service: ZoneSvc) -> ZoneV1:
    """Create a zone (version 1, `201`) or save its next version (`200`). Every version is kept."""
    if service.save(camera_id, zone_id, zone, editor.uid) == "updated":
        response.status_code = 200
    return zone


@v1.get("/cameras/{camera_id}/zones", tags=["zones"], response_model=ZoneList)
def list_zones(camera_id: CameraId, _: Operator, service: ZoneSvc) -> ZoneList:
    """Every current zone on the camera, enabled or not (operators only). An unknown camera has no zones (empty list)."""
    return ZoneList(camera_id=camera_id, zones=service.list(camera_id))


@v1.get("/cameras/{camera_id}/zones/{zone_id}", tags=["zones"], response_model=ZoneV1)
def get_zone(camera_id: CameraId, zone_id: ZoneId, _: Operator, service: ZoneSvc) -> ZoneV1:
    return service.get(camera_id, zone_id)


@v1.get("/worker/cameras/{camera_id}/zones", tags=["worker"], response_model=WorkerZoneList, dependencies=[Depends(require_worker)])
def worker_zones(camera_id: CameraId, service: ZoneSvc) -> WorkerZoneList:
    """Current zones for the worker's camera (worker key only). An unknown camera has no zones (empty list)."""
    return WorkerZoneList(camera_id=camera_id, zones=service.list_for_worker(camera_id))


# ---------------------------------------------------------------- camera preview
Previews = Annotated[PreviewStore, Depends(get_preview_store)]


@v1.put("/worker/cameras/{camera_id}/preview", tags=["worker"], status_code=204, dependencies=[Depends(require_worker)],
        responses={413: {"description": "Image too large"}, 415: {"description": "Not image/jpeg"},
                   422: {"description": "Not a complete JPEG"}})
async def put_preview(
    camera_id: CameraId,
    request: Request,
    store: Previews,
    content_type: Annotated[str, Header()] = "",
    x_captured_at: Annotated[str | None, Header()] = None,
) -> Response:
    """Latest preview frame from the worker (worker key only): a raw `image/jpeg` body. Only the newest frame is kept,
    in memory. `X-Captured-At` (RFC 3339) is when the worker read the frame."""
    if content_type.split(";")[0].strip().lower() != "image/jpeg":
        raise ApiError(415, "unsupported_media_type", "Send the preview as a raw body with Content-Type: image/jpeg.")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > store.max_bytes:
        raise ApiError(413, "preview_too_large", f"Preview images must be at most {store.max_bytes} bytes.")
    captured_at = None
    if x_captured_at:
        try:
            captured_at = datetime.fromisoformat(x_captured_at.replace("Z", "+00:00"))
        except ValueError:
            raise ApiError(422, "invalid_captured_at", "X-Captured-At must be an RFC 3339 timestamp.") from None
        if captured_at.tzinfo is None:
            raise ApiError(422, "invalid_captured_at", "X-Captured-At must include a timezone offset.")
    store.put(camera_id, await request.body(), captured_at)
    return Response(status_code=204)


@v1.get("/cameras/{camera_id}/preview", tags=["cameras"], response_class=Response,
        responses={200: {"content": {"image/jpeg": {}}, "description": "Latest preview frame"},
                   404: {"description": "No preview received yet (preview_not_available)"}})
def get_preview(camera_id: CameraId, _: Operator, store: Previews) -> Response:
    """Latest preview frame for a camera (operators only). `X-Preview-Age-Seconds` is how long ago the API received it,
    by the API's clock, so clients can mark the preview stale without trusting their own clock."""
    preview = store.get(camera_id)
    headers = {
        "Cache-Control": "no-store",
        "X-Preview-Age-Seconds": f"{preview.age_seconds():.1f}",
        "X-Camera-Id": camera_id,
    }
    if preview.captured_at is not None:
        headers["X-Captured-At"] = preview.captured_at.isoformat()
    return Response(content=preview.image, media_type="image/jpeg", headers=headers)


# ---------------------------------------------------------------- live video, detections and push
@v1.get("/cameras/{camera_id}/live", tags=["cameras"], response_model=LiveVideo,
        responses={404: {"description": "No live video configured for this camera (live_not_configured)"}})
def get_live_video(camera_id: CameraId, _: Operator, settings: Annotated[Settings, Depends(get_settings)]) -> LiveVideo:
    """Where the dashboard plays this camera's live video (WebRTC/WHEP from the relay, set in CAMERA_LIVE_URLS).
    The video comes straight from the relay and never waits for detection."""
    url = settings.camera_live_url_map().get(camera_id)
    if url is None:
        raise ApiError(404, "live_not_configured", "No live video is configured for this camera; use the preview.")
    return LiveVideo(camera_id=camera_id, kind="webrtc-whep", url=url)


@v1.put("/worker/cameras/{camera_id}/detections", tags=["worker"], status_code=204, dependencies=[Depends(require_worker)])
def put_detections(camera_id: CameraId, frame: DetectionFrame, hub: Hub) -> Response:
    """People found in one analysed frame (worker key only). Relayed at once to dashboards watching this camera, which
    draw the boxes over the live video; nothing is stored. Alerts never come from this: they are sent as events."""
    hub.publish("detections", {"camera_id": camera_id, **frame.model_dump(mode="json")}, camera_id)
    return Response(status_code=204)


STREAM_MAX_SECONDS = 50 * 60  # the stream ends before the sign-in token (1 h) expires; the client reconnects
STREAM_KEEPALIVE_SECONDS = 15


@v1.get("/stream", tags=["incidents"], response_class=StreamingResponse,
        responses={200: {"content": {"text/event-stream": {}}, "description": "Server-Sent Events"}})
async def live_stream(
    request: Request,
    _: Operator,
    hub: Hub,
    cameras: Annotated[str | None, Query(max_length=650, pattern=r"^[a-z0-9][a-z0-9_-]{0,63}(,[a-z0-9][a-z0-9_-]{0,63}){0,9}$")] = None,
) -> StreamingResponse:
    """Server-Sent Events for signed-in operators: `incident` (created or merged, sent as soon as it is stored) and,
    for the cameras listed in `cameras`, `detections` (every analysed frame). Comments are sent every 15 s to keep
    the connection open. Clients re-read GET /v1/incidents after reconnecting, since nothing is replayed."""
    sub = hub.subscribe(frozenset(cameras.split(",")) if cameras else frozenset())

    async def events():
        ends = time.monotonic() + STREAM_MAX_SECONDS
        try:
            yield "retry: 3000\n\n" + sse("hello", '{"keepalive_seconds":%d}' % STREAM_KEEPALIVE_SECONDS)
            while time.monotonic() < ends:
                try:
                    kind, data = await asyncio.wait_for(sub.queue.get(), timeout=STREAM_KEEPALIVE_SECONDS)
                except TimeoutError:
                    if await request.is_disconnected():
                        break
                    yield ": keep-alive\n\n"
                    continue
                yield sse(kind, data)
        finally:
            hub.unsubscribe(sub)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


# ---------------------------------------------------------------- alert evidence
EvidenceSvc = Annotated[EvidenceService, Depends(get_evidence_service)]
EvidenceFile = Annotated[str, Path(pattern=r"^[0-9a-f-]{36}\.jpg$")]


@v1.put("/worker/evidence/{camera_id}/{file_name}", tags=["worker"], status_code=201, dependencies=[Depends(require_worker)],
        responses={200: {"description": "Already stored (kept unchanged)"}, 413: {"description": "Image too large"},
                   415: {"description": "Not image/jpeg"}, 422: {"description": "Not a complete JPEG"}})
async def put_evidence(
    camera_id: CameraId,
    file_name: EvidenceFile,
    request: Request,
    service: EvidenceSvc,
    content_type: Annotated[str, Header()] = "",
    x_captured_at: Annotated[str | None, Header()] = None,
) -> Response:
    """Alert snapshot from the worker (worker key only): the analysed frame that triggered the event, as a raw
    `image/jpeg` body at the path named by the event's evidence URI (`evidence/<camera_id>/<event_id>.jpg`)."""
    if content_type.split(";")[0].strip().lower() != "image/jpeg":
        raise ApiError(415, "unsupported_media_type", "Send the snapshot as a raw body with Content-Type: image/jpeg.")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > service.max_bytes:
        raise ApiError(413, "evidence_too_large", f"Evidence images must be at most {service.max_bytes} bytes.")
    captured_at = None
    if x_captured_at:
        try:
            captured_at = datetime.fromisoformat(x_captured_at.replace("Z", "+00:00"))
        except ValueError:
            raise ApiError(422, "invalid_captured_at", "X-Captured-At must be an RFC 3339 timestamp.") from None
        if captured_at.tzinfo is None:
            raise ApiError(422, "invalid_captured_at", "X-Captured-At must include a timezone offset.")
    body = await request.body()
    created = await asyncio.to_thread(service.put, camera_id, parse_file_name(file_name), body, captured_at)
    return Response(status_code=201 if created else 200)


@v1.get("/evidence/{camera_id}/{file_name}", tags=["incidents"], response_class=Response,
        responses={200: {"content": {"image/jpeg": {}}}, 404: {"description": "Not uploaded (yet)"}})
def get_evidence(camera_id: CameraId, file_name: EvidenceFile, _: Operator, service: EvidenceSvc) -> Response:
    """An alert snapshot, at the path of the incident's evidence URI (`evidence/<camera_id>/<event_id>.jpg`)."""
    item = service.get(camera_id, parse_file_name(file_name))
    headers = {"Cache-Control": "private, max-age=86400"}
    if item.captured_at is not None:
        headers["X-Captured-At"] = item.captured_at.isoformat()
    return Response(content=item.image, media_type="image/jpeg", headers=headers)


# ---------------------------------------------------------------- notifications on phones and laptops
@v1.get("/push/config", tags=["notifications"], response_model=PushConfig)
def get_push_config(_: Operator, push: Push) -> PushConfig:
    """The key browsers subscribe with, or null when notifications are not set up on this server."""
    return PushConfig(public_key=push.public_key)


@v1.put("/push/subscription", tags=["notifications"], status_code=204, responses={503: {"description": "Not set up (push_disabled)"}})
def put_push_subscription(sub: PushSubscribe, principal: Operator, push: Push) -> Response:
    """Send new incidents to this browser. Repeating it renews the subscription (it ends 30 days after the last renewal)."""
    push.subscribe(sub, principal.uid)
    return Response(status_code=204)


@v1.post("/push/subscription/remove", tags=["notifications"], status_code=204)
def remove_push_subscription(sub: PushEndpoint, _: Operator, push: Push) -> Response:
    push.unsubscribe(sub.endpoint)
    return Response(status_code=204)


@v1.post("/push/test", tags=["notifications"], status_code=204,
         responses={404: {"description": "This device is not subscribed"}, 502: {"description": "Refused by the push service"}})
def send_test_push(sub: PushEndpoint, principal: Operator, push: Push) -> Response:
    """A test notification to the caller's own device. Creates no incident."""
    push.send_test(sub.endpoint, principal.uid)
    return Response(status_code=204)
