"""HTTP routes. Thin: validate input, check access, call the service."""

import asyncio
import time
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    Header,
    Path,
    Query,
    Request,
    Response,
)
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import AwareDatetime

from ..browsers import (
    PROOF_HEADER,
    BrowserPrincipal,
    BrowserRegistry,
    ReplayGuard,
    public_jwk,
    signed_path,
    thumbprint,
    verify_proof,
)
from ..config import Settings, get_settings
from ..dependencies import (
    get_browser_registry,
    get_evidence_service,
    get_incident_service,
    get_live_hub,
    get_live_runner,
    get_people_service,
    get_preview_store,
    get_push_service,
    get_replay_guard,
    get_repository,
    get_response_service,
    get_session_registry,
    get_zone_service,
)
from ..errors import ApiError, error_body
from ..repositories.base import IncidentRepository
from ..schemas.browsers import (
    BrowserInfo,
    BrowserJoin,
    BrowserRecover,
    BrowserRegister,
    BrowserRegistered,
    BrowserUpdate,
    Invite,
    LiveJoin,
    Team,
    TeamDevice,
)
from ..schemas.events import IngestResult, VisionEventV1
from ..schemas.incidents import (
    AcknowledgeRequest,
    DrillRequest,
    DrillResult,
    Incident,
    IncidentFilters,
    IncidentList,
    IncidentStatus,
    IncidentType,
    ResolveRequest,
    SosLocation,
    SosRequest,
)
from ..schemas.live import DetectionFrame, LiveVideo, MonitoringStatus
from ..schemas.people import (
    Card,
    CheckinReport,
    EntryReport,
    IdentityList,
    IncidentIdentity,
    PeopleList,
    Permission,
    PermissionCreate,
    PersonCreate,
    PersonDetail,
    Pilot,
    PilotSave,
    ReviewRequest,
    WorkerCheckinPoint,
)
from ..schemas.push import PushConfig, PushEndpoint, PushReceipt, PushSubscribe
from ..schemas.zones import WorkerZoneList, ZoneList, ZoneV1
from ..security import (
    IngestSource,
    Principal,
    require_browser,
    require_ingest,
    require_operator,
    require_zone_editor,
)
from ..services.drill import PICTURE_PROBLEMS
from ..services.evidence import EvidenceService, parse_file_name
from ..services.incidents import IncidentService
from ..services.live import LiveHub, sse
from ..services.people import PeopleService
from ..services.previews import PreviewStore
from ..services.push import PushService
from ..services.response import ResponseService
from ..services.runner import LiveRunner
from ..services.sessions import SessionRegistry, room_for
from ..services.zones import ZoneService

Service = Annotated[IncidentService, Depends(get_incident_service)]
Operator = Annotated[Principal, Depends(require_operator)]
# Monitoring data: a signed-in operator AND this browser's key. Only `owner_id`'s data may be read or changed.
Browser = Annotated[BrowserPrincipal, Depends(require_browser)]
# Worker data: a session ingest token (stored as that session owner's) or the laptop worker key (no owner).
Ingest = Annotated[IngestSource, Depends(require_ingest)]
Hub = Annotated[LiveHub, Depends(get_live_hub)]
Push = Annotated[PushService, Depends(get_push_service)]
Response_ = Annotated[ResponseService, Depends(get_response_service)]
Registry = Annotated[BrowserRegistry, Depends(get_browser_registry)]

health_router = APIRouter(tags=["health"])
v1 = APIRouter(prefix="/v1")


@health_router.get("/health")
def health(repo: Annotated[IncidentRepository, Depends(get_repository)]) -> JSONResponse:
    try:
        repo.ping()
    except Exception:
        return JSONResponse(error_body("storage_unavailable", "Storage is not reachable."), status_code=503)
    return JSONResponse({"status": "ok", "storage": "ok"})


@v1.post("/events", tags=["worker"], response_model=IngestResult, status_code=201,
         responses={200: {"description": "Duplicate or merged event", "model": IngestResult}})
def ingest_event(event: VisionEventV1, response: Response, source: Ingest, service: Service, hub: Hub, loop: Response_, background: BackgroundTasks) -> IngestResult:
    result, incident = service.ingest_with_incident(event, source.owner_id, source.session_id)
    if result.outcome != "created":
        response.status_code = 200
    else:
        background.add_task(loop.opened, incident)  # after the answer; once per incident, not per event
    if result.outcome != "duplicate":
        # Push to open dashboards right away; they no longer wait for their next incident refresh.
        hub.publish("incident", {"outcome": result.outcome, "event_id": str(event.event_id),
                                 "incident": incident.model_dump(mode="json")}, owner_id=incident.owner_id)
    return result


@v1.get("/incidents", tags=["incidents"], response_model=IncidentList)
def list_incidents(
    browser: Browser,
    service: Service,
    status: IncidentStatus | None = None,
    camera_id: Annotated[str | None, Query(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")] = None,
    event_type: IncidentType | None = None,
    occurred_from: AwareDatetime | None = Query(default=None, description="RFC 3339 with offset"),
    occurred_to: AwareDatetime | None = Query(default=None, description="RFC 3339 with offset"),
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> IncidentList:
    filters = IncidentFilters(status=status, camera_id=camera_id, event_type=event_type, occurred_from=occurred_from, occurred_to=occurred_to)
    return service.list(browser.owner_id, filters, limit, cursor)


@v1.get("/incidents/{incident_id}", tags=["incidents"], response_model=Incident)
def get_incident(incident_id: str, browser: Browser, service: Service) -> Incident:
    return service.get(incident_id, browser.owner_id)


@v1.post("/incidents/{incident_id}/acknowledge", tags=["incidents"], response_model=Incident)
def acknowledge_incident(
    incident_id: str,
    principal: Operator,
    browser: Browser,
    service: Service,
    registry: Registry,
    loop: Response_,
    background: BackgroundTasks,
    body: Annotated[AcknowledgeRequest | None, Body()] = None,
) -> Incident:
    """This device is responding. The first answer is kept, the escalation ends and the other devices are told."""
    label = registry.active(browser.browser_id).name
    before = service.get(incident_id, browser.owner_id).status
    incident = service.acknowledge(incident_id, browser.owner_id, principal.uid, body.note if body else None, browser.browser_id, label)
    if before == "new" and incident.acknowledged_by_browser == browser.browser_id:
        loop.answered(incident)
        background.add_task(loop.tell_answered, incident, browser.browser_id)
    return incident


@v1.post("/incidents/{incident_id}/resolve", tags=["incidents"], response_model=Incident)
def resolve_incident(incident_id: str, body: ResolveRequest, principal: Operator, browser: Browser, loop: Response_, background: BackgroundTasks) -> Incident:
    """What was found. Closes the incident; the first outcome is kept. The device that pressed SOS cancels it this way."""
    incident, closed = loop.resolve(incident_id, browser, principal.uid, body.outcome, body.note)
    if closed:
        background.add_task(loop.tell_answered, incident, browser.browser_id)
    return incident


@v1.post("/sos", tags=["incidents"], response_model=Incident, status_code=201)
def raise_sos(body: SosRequest, response: Response, browser: Browser, loop: Response_, background: BackgroundTasks) -> Incident:
    """Call the team for help: alerts every other device at once and escalates like any alert. It contacts nobody
    outside the team, and never the police or an ambulance."""
    incident, created = loop.sos(browser, body)
    if created:
        background.add_task(loop.opened, incident)
    else:
        response.status_code = 200
    return incident


@v1.post("/sos/{incident_id}/location", tags=["incidents"], response_model=Incident)
def update_sos_location(incident_id: str, body: SosLocation, browser: Browser, loop: Response_) -> Incident:
    return loop.sos_location(incident_id, browser, body.location)


@v1.post("/drills", tags=["incidents"], response_model=Incident, status_code=201)
def start_drill(body: DrillRequest, response: Response, browser: Browser, loop: Response_) -> Incident:
    """Test the whole chain now: camera, picture, detector and zone rule, alert, phone, person. Follow the incident's
    `checks`. While one is running for this camera, that one is returned (200)."""
    incident, created = loop.start_drill(browser, body.camera_id)
    if not created:
        response.status_code = 200
    return incident


@v1.get("/monitoring/status", tags=["live"], response_model=MonitoringStatus)
def monitoring_status(browser: Browser, loop: Response_) -> dict:
    """Which cameras are being analysed right now, measured by frames that reached the API (not by what was started)."""
    return {"cameras": loop.cameras(browser.owner_id)}


# ---------------------------------------------------------------- zones
CameraId = Annotated[str, Path(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")]
ZoneId = Annotated[str, Path(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")]
ZoneSvc = Annotated[ZoneService, Depends(get_zone_service)]
ZoneEditor = Annotated[Principal, Depends(require_zone_editor)]


@v1.put("/cameras/{camera_id}/zones/{zone_id}", tags=["zones"], response_model=ZoneV1, status_code=201,
        responses={200: {"description": "Zone updated to the next version", "model": ZoneV1},
                   409: {"description": "Version is not the next one (stale edit)"}})
def put_zone(camera_id: CameraId, zone_id: ZoneId, zone: ZoneV1, response: Response, editor: ZoneEditor, browser: Browser, service: ZoneSvc) -> ZoneV1:
    """Create a zone (version 1, `201`) or save its next version (`200`) on this browser's camera. Every version is kept."""
    if service.save(browser.owner_id, camera_id, zone_id, zone, editor.uid) == "updated":
        response.status_code = 200
    return zone


@v1.get("/cameras/{camera_id}/zones", tags=["zones"], response_model=ZoneList)
def list_zones(camera_id: CameraId, browser: Browser, service: ZoneSvc) -> ZoneList:
    """Every current zone on this browser's camera, enabled or not. An unknown camera has no zones (empty list)."""
    return ZoneList(camera_id=camera_id, zones=service.list(browser.owner_id, camera_id))


@v1.get("/cameras/{camera_id}/zones/{zone_id}", tags=["zones"], response_model=ZoneV1)
def get_zone(camera_id: CameraId, zone_id: ZoneId, browser: Browser, service: ZoneSvc) -> ZoneV1:
    return service.get(browser.owner_id, camera_id, zone_id)


@v1.get("/worker/cameras/{camera_id}/zones", tags=["worker"], response_model=WorkerZoneList)
def worker_zones(camera_id: CameraId, source: Ingest, service: ZoneSvc) -> WorkerZoneList:
    """Current zones for the sender's camera: the session owner's, or (laptop worker key) those with no owner."""
    return WorkerZoneList(camera_id=camera_id, zones=service.list_for_worker(source.owner_id, camera_id))


# ---------------------------------------------------------------- camera preview
Previews = Annotated[PreviewStore, Depends(get_preview_store)]


@v1.put("/worker/cameras/{camera_id}/preview", tags=["worker"], status_code=204,
        responses={413: {"description": "Image too large"}, 415: {"description": "Not image/jpeg"},
                   422: {"description": "Not a complete JPEG"}})
async def put_preview(
    camera_id: CameraId,
    request: Request,
    source: Ingest,
    store: Previews,
    loop: Response_,
    content_type: Annotated[str, Header()] = "",
    x_captured_at: Annotated[str | None, Header()] = None,
    x_picture: Annotated[str | None, Header()] = None,
) -> Response:
    """Latest preview frame from the worker (worker key only): a raw `image/jpeg` body. Only the newest frame is kept,
    in memory. `X-Captured-At` (RFC 3339) is when the worker read the frame. `X-Picture`: frozen, dark or covered when
    the worker finds that it shows nothing useful. The answer's `X-Drill` asks the worker to run a proof drill."""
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
    store.put(camera_id, await request.body(), captured_at, source.owner_id)
    loop.frame_seen(source.owner_id, source.session_id, camera_id, x_picture if x_picture in PICTURE_PROBLEMS else None)
    waiting = loop.drill_for(source.owner_id, camera_id)
    return Response(status_code=204, headers={"X-Drill": waiting} if waiting else None)


@v1.post("/worker/drills/{drill_id}", tags=["worker"], status_code=204)
def drill_result(drill_id: UUID, body: DrillResult, source: Ingest, loop: Response_) -> Response:
    loop.drill_result(source.owner_id, str(drill_id), body)
    return Response(status_code=204)


@v1.get("/cameras/{camera_id}/preview", tags=["cameras"], response_class=Response,
        responses={200: {"content": {"image/jpeg": {}}, "description": "Latest preview frame"},
                   404: {"description": "No preview received yet (preview_not_available)"}})
def get_preview(camera_id: CameraId, browser: Browser, store: Previews) -> Response:
    """Latest preview frame for a camera (operators only). `X-Preview-Age-Seconds` is how long ago the API received it,
    by the API's clock, so clients can mark the preview stale without trusting their own clock."""
    preview = store.get(camera_id, browser.owner_id)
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


@v1.put("/worker/cameras/{camera_id}/detections", tags=["worker"], status_code=204)
def put_detections(camera_id: CameraId, frame: DetectionFrame, source: Ingest, hub: Hub) -> Response:
    """People found in one analysed frame (worker key only). Relayed at once to dashboards watching this camera, which
    draw the boxes over the live video; nothing is stored. Alerts never come from this: they are sent as events."""
    hub.publish("detections", {"camera_id": camera_id, **frame.model_dump(mode="json")}, camera_id, source.owner_id)
    return Response(status_code=204)


STREAM_MAX_SECONDS = 10 * 60  # the client reconnects, and the sign-in and browser are checked again
STREAM_KEEPALIVE_SECONDS = 15


@v1.get("/stream", tags=["incidents"], response_class=StreamingResponse,
        responses={200: {"content": {"text/event-stream": {}}, "description": "Server-Sent Events"}})
async def live_stream(
    request: Request,
    browser: Browser,
    hub: Hub,
    cameras: Annotated[str | None, Query(max_length=650, pattern=r"^[a-z0-9][a-z0-9_-]{0,63}(,[a-z0-9][a-z0-9_-]{0,63}){0,9}$")] = None,
) -> StreamingResponse:
    """Server-Sent Events for signed-in operators: `incident` (created or merged, sent as soon as it is stored) and,
    for the cameras listed in `cameras`, `detections` (every analysed frame). Comments are sent every 15 s to keep
    the connection open. Clients re-read GET /v1/incidents after reconnecting, since nothing is replayed."""
    sub = hub.subscribe(frozenset(cameras.split(",")) if cameras else frozenset(), browser.owner_id, browser.browser_id)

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
                if sub.closed:  # this device was removed from the team
                    break
                yield sse(kind, data)
        finally:
            hub.unsubscribe(sub)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


# ---------------------------------------------------------------- alert evidence
EvidenceSvc = Annotated[EvidenceService, Depends(get_evidence_service)]
EvidenceFile = Annotated[str, Path(pattern=r"^[0-9a-f-]{36}\.jpg$")]


@v1.put("/worker/evidence/{camera_id}/{file_name}", tags=["worker"], status_code=201,
        responses={200: {"description": "Already stored (kept unchanged)"}, 413: {"description": "Image too large"},
                   415: {"description": "Not image/jpeg"}, 422: {"description": "Not a complete JPEG"}})
async def put_evidence(
    camera_id: CameraId,
    file_name: EvidenceFile,
    request: Request,
    source: Ingest,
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
    created = await asyncio.to_thread(service.put, camera_id, parse_file_name(file_name), body, captured_at, source.owner_id, source.session_id)
    return Response(status_code=201 if created else 200)


@v1.get("/evidence/{camera_id}/{file_name}", tags=["incidents"], response_class=Response,
        responses={200: {"content": {"image/jpeg": {}}}, 404: {"description": "Not uploaded (yet)"}})
def get_evidence(camera_id: CameraId, file_name: EvidenceFile, browser: Browser, service: EvidenceSvc) -> Response:
    """An alert snapshot of this browser's, at the path of the incident's evidence URI
    (`evidence/<camera_id>/<event_id>.jpg`). Another browser's snapshot is "not found"."""
    item = service.get(camera_id, parse_file_name(file_name), browser.owner_id)
    headers = {"Cache-Control": "private, no-store"}
    if item.captured_at is not None:
        headers["X-Captured-At"] = item.captured_at.isoformat()
    return Response(content=item.image, media_type="image/jpeg", headers=headers)


# ---------------------------------------------------------------- notifications on phones and laptops
@v1.get("/push/config", tags=["notifications"], response_model=PushConfig)
def get_push_config(_: Operator, push: Push) -> PushConfig:
    """The key browsers subscribe with, or null when notifications are not set up on this server."""
    return PushConfig(public_key=push.public_key)


@v1.put("/push/subscription", tags=["notifications"], status_code=204, responses={503: {"description": "Not set up (push_disabled)"}})
def put_push_subscription(sub: PushSubscribe, principal: Operator, browser: Browser, push: Push) -> Response:
    """Send this browser's new incidents to this device. Repeating it renews the subscription (it ends 30 days after
    the last renewal)."""
    push.subscribe(sub, principal.uid, browser.owner_id, browser.browser_id)
    return Response(status_code=204)


@v1.post("/push/subscription/remove", tags=["notifications"], status_code=204)
def remove_push_subscription(sub: PushEndpoint, _: Operator, push: Push) -> Response:
    push.unsubscribe(sub.endpoint)
    return Response(status_code=204)


@v1.post("/push/receipt", tags=["notifications"], status_code=204)
def push_receipt(body: PushReceipt, loop: Response_) -> Response:
    """A device showed a notification. No sign-in: a service worker has none. The one-time token, which only that
    device could read, is the permission, and the answer never says whether it was known."""
    loop.delivered(body.receipt)
    return Response(status_code=204)


@v1.post("/push/test", tags=["notifications"], status_code=204,
         responses={404: {"description": "This device is not subscribed"}, 502: {"description": "Refused by the push service"}})
def send_test_push(sub: PushEndpoint, principal: Operator, browser: Browser, push: Push) -> Response:
    """A test notification to the caller's own device. Creates no incident."""
    push.send_test(sub.endpoint, principal.uid, browser.owner_id)
    return Response(status_code=204)


# ---------------------------------------------------------------- this browser's key
Guard = Annotated[ReplayGuard, Depends(get_replay_guard)]


def _new_key_proof(request: Request, guard: ReplayGuard, raw_key: object) -> dict[str, str]:
    """A request signed by the NEW key it carries (registration and recovery)."""
    try:
        key = public_jwk(raw_key)
    except ValueError:
        raise ApiError(422, "invalid_public_key", "public_key must be a P-256 public key (JWK).") from None

    def key_for(header: dict) -> dict:
        try:
            if thumbprint(public_jwk(header.get("jwk"))) == thumbprint(key):
                return key
        except (ValueError, KeyError, TypeError):
            pass
        raise ApiError(401, "invalid_browser_proof", "The browser proof must be signed with the key being registered.")

    verify_proof(request.headers.get(PROOF_HEADER), request.method, signed_path(request), key_for, guard)
    return key


@v1.post("/browsers", tags=["browsers"], response_model=BrowserRegistered)
def register_browser(body: BrowserRegister, request: Request, _: Operator, registry: Registry, guard: Guard) -> BrowserRegistered:
    """Set up this browser profile: register its public key. The first time, the answer has a recovery code, shown
    once; only its hash is kept. Registering the same key again returns no code."""
    record, code = registry.register(_new_key_proof(request, guard, body.public_key), body.label)
    return BrowserRegistered(browser_id=record.browser_id, created_at=record.created_at, recovery_code=code)


@v1.get("/browsers/me", tags=["browsers"], response_model=BrowserInfo)
def this_browser(browser: Browser, registry: Registry) -> BrowserInfo:
    record = registry.active(browser.browser_id)
    return BrowserInfo(browser_id=record.browser_id, created_at=record.created_at, label=record.label, role=record.role)


@v1.put("/browsers/me", tags=["browsers"], response_model=BrowserInfo)
def describe_browser(body: BrowserUpdate, browser: Browser, registry: Registry) -> BrowserInfo:
    """This device's name (what the team sees when it answers) and its place in the escalation."""
    record = registry.rename(browser.browser_id, body.label, body.role)
    return BrowserInfo(browser_id=record.browser_id, created_at=record.created_at, label=record.label, role=record.role)


@v1.get("/team", tags=["browsers"], response_model=Team)
def get_team(browser: Browser, registry: Registry, push: Push, settings: Annotated[Settings, Depends(get_settings)]) -> Team:
    """The devices that share this monitoring data, and whether an alert can reach them."""
    reachable = push.subscribed(browser.owner_id) if push.public_key else set()
    return Team(escalation_seconds=settings.escalation_seconds, devices=[
        TeamDevice(browser_id=r.browser_id, created_at=r.created_at, label=r.name, role=r.role, this_device=r.browser_id == browser.browser_id,
                   notifications=r.browser_id in reachable) for r in registry.members(browser.owner_id)])


@v1.post("/team/invite", tags=["browsers"], response_model=Invite)
def invite_device(response: Response, browser: Browser, registry: Registry) -> Invite:
    """A code for one more device: it works once, for ten minutes. Whoever uses it sees this team's cameras and alerts."""
    response.headers["Cache-Control"] = "no-store"
    code, expires_at = registry.invite(browser.owner_id)
    return Invite(code=code, expires_at=expires_at)


@v1.post("/team/join", tags=["browsers"], response_model=BrowserInfo)
def join_team(body: BrowserJoin, request: Request, _: Operator, registry: Registry, guard: Guard) -> BrowserInfo:
    record = registry.join(_new_key_proof(request, guard, body.public_key), body.invite_code, body.label, body.role)
    return BrowserInfo(browser_id=record.browser_id, created_at=record.created_at, label=record.label, role=record.role)


@v1.post("/team/{browser_id}/remove", tags=["browsers"], status_code=204)
def remove_device(browser_id: Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{43}$")], browser: Browser, registry: Registry, push: Push, hub: Hub) -> Response:
    """Stop another device: it loses the data, the live stream and the notifications now."""
    if browser_id == browser.browser_id:
        raise ApiError(409, "this_device", "Use “forget this browser” to remove the device you are using.")
    registry.remove(browser.owner_id, browser_id)
    push.remove_device(browser_id)
    hub.disconnect(browser_id)
    return Response(status_code=204)


@v1.post("/browsers/forget", tags=["browsers"], status_code=204)
def forget_browser(browser: Browser, registry: Registry) -> Response:
    """Stop this browser key. Its monitoring data stays stored; only the recovery code shows it again."""
    registry.forget(browser.browser_id)
    return Response(status_code=204)


@v1.post("/browsers/recover", tags=["browsers"], response_model=BrowserRegistered)
def recover_browser(body: BrowserRecover, request: Request, _: Operator, registry: Registry, guard: Guard) -> BrowserRegistered:
    """Move monitoring data to this new browser with a recovery code. Earlier keys of that data stop working, and the
    answer has a NEW recovery code (the used one no longer works)."""
    try:
        record, code = registry.recover(_new_key_proof(request, guard, body.public_key), body.recovery_code, body.label)
    except KeyError:
        raise ApiError(400, "invalid_recovery_code", "That recovery code is not valid.") from None
    return BrowserRegistered(browser_id=record.browser_id, created_at=record.created_at, recovery_code=code)


# ---------------------------------------------------------------- private live monitoring
Sessions = Annotated[SessionRegistry, Depends(get_session_registry)]


def _runner(runner: LiveRunner | None) -> LiveRunner:
    if runner is None:
        raise ApiError(503, "live_disabled", "Live monitoring is not set up on this server.")
    return runner


Runner = Annotated[LiveRunner | None, Depends(get_live_runner)]
BUSY = {"state": "busy", "text": "No GPU is free right now. Try again later."}


def _own_state(state: dict, owner_id: str) -> dict:
    """The runner's state as this browser may see it: its own session in full, someone else's not at all (only that
    the GPU is busy; a failed session of another browser does not hold the GPU, so it shows as off)."""
    owner = state.get("owner")
    if owner is None or owner == owner_id:
        return {k: v for k, v in state.items() if k in ("state", "text", "id")}
    if state.get("dead"):
        return {"state": "off", "text": "Monitoring is off."}
    return dict(BUSY)


@v1.post("/live/state", tags=["live"])
def live_state(browser: Browser, runner: Runner) -> dict:
    return _own_state(_runner(runner).call("/internal/state", {"owner": browser.owner_id}), browser.owner_id)


@v1.post("/live/start", tags=["live"])
def live_start(browser: Browser, runner: Runner, sessions: Sessions) -> dict:
    """Start this browser's monitoring session: one GPU, with the runner's limits. If another browser's session holds
    the GPU, the answer says only that no GPU is free."""
    run = _runner(runner)
    session, token = sessions.create(browser.owner_id)
    state = run.call("/internal/start", {"id": session.session_id, "owner": browser.owner_id, "room": room_for(browser.owner_id),
                                         "token": token})
    if state.get("owner") not in (None, browser.owner_id) or state.get("id") != session.session_id:
        sessions.end(session.session_id)  # not started (GPU busy, daily limit, or this browser's session already running)
    return _own_state(state, browser.owner_id)


@v1.post("/live/stop", tags=["live"])
def live_stop(browser: Browser, runner: Runner, sessions: Sessions, loop: Response_) -> dict:
    """Stop this browser's own session. Its incidents and snapshots stay, visible only in this browser."""
    state = _runner(runner).call("/internal/stop", {"owner": browser.owner_id})
    if state.get("stopped_id"):
        sessions.end(str(state["stopped_id"]))
    loop.expect_silence(browser.owner_id, session_id=state.get("stopped_id"))
    return _own_state(state, browser.owner_id)


@v1.post("/live/cameras/{camera_id}/stopped", tags=["live"], status_code=204)
def live_camera_stopped(camera_id: CameraId, browser: Browser, loop: Response_) -> Response:
    """Someone turned this camera off on purpose, so its silence is not an alert."""
    loop.expect_silence(browser.owner_id, camera_id=camera_id)
    return Response(status_code=204)


@v1.post("/live/join", tags=["live"])
def live_join(body: LiveJoin, browser: Browser, runner: Runner) -> dict:
    """A LiveKit pass for this browser's own room only: to watch, or (with `camera`) to send this device's camera."""
    return _runner(runner).call("/internal/join", {"room": room_for(browser.owner_id), "camera": body.camera, "device": body.device})


@v1.post("/worker/session/end", tags=["worker"], status_code=204)
def worker_session_end(source: Ingest, sessions: Sessions, loop: Response_, background: BackgroundTasks) -> Response:
    """The GPU worker reports that its session ended (with the session's own ingest token)."""
    if source.session_id:
        sessions.end(source.session_id)
        background.add_task(loop.session_ended, source.owner_id, source.session_id)
    return Response(status_code=204)


# ---------------------------------------------------------------- Registered People (pilot: one camera, one zone)
# All of it belongs to this browser, like zones. Supervisors and admins make changes and see names; every operator
# sees an incident's identity status and can review it.
People = Annotated[PeopleService, Depends(get_people_service)]
PersonId = Annotated[str, Path(pattern=r"^per_[0-9a-f]{24}$")]
PermissionId = Annotated[str, Path(pattern=r"^prm_[0-9a-f]{24}$")]


@v1.get("/people/pilot", tags=["people"], response_model=Pilot | None)
def get_pilot(browser: Browser, people: People) -> Pilot | None:
    """The pilot's camera, zone and check-in spot, or null when it is not set up in this browser."""
    return people.pilot(browser.owner_id)


@v1.put("/people/pilot", tags=["people"], response_model=Pilot)
def put_pilot(body: PilotSave, _: ZoneEditor, browser: Browser, people: People) -> Pilot:
    return people.save_pilot(browser.owner_id, browser.browser_id, body)


@v1.get("/people", tags=["people"], response_model=PeopleList)
def list_people(_: ZoneEditor, browser: Browser, people: People) -> PeopleList:
    return PeopleList(items=people.people(browser.owner_id))


@v1.post("/people", tags=["people"], response_model=PersonDetail, status_code=201)
def register_person(body: PersonCreate, _: ZoneEditor, browser: Browser, people: People) -> PersonDetail:
    """Register an adult who agreed to the notice. This gives no permission and no card."""
    return people.register(browser.owner_id, browser.browser_id, body)


@v1.post("/people/{person_id}/withdraw", tags=["people"], response_model=PersonDetail)
def withdraw_person(person_id: PersonId, _: ZoneEditor, browser: Browser, people: People) -> PersonDetail:
    """Consent withdrawn: erases the name, the card and every permission. It cannot be undone."""
    return people.withdraw(browser.owner_id, browser.browser_id, person_id)


@v1.post("/people/{person_id}/card", tags=["people"], response_model=Card)
def issue_card(person_id: PersonId, response: Response, _: ZoneEditor, browser: Browser, people: People) -> Card:
    """A new QR card, shown once. The person's earlier card stops working."""
    response.headers["Cache-Control"] = "no-store"
    return people.issue_card(browser.owner_id, browser.browser_id, person_id)


@v1.post("/people/{person_id}/card/cancel", tags=["people"], status_code=204)
def cancel_card(person_id: PersonId, _: ZoneEditor, browser: Browser, people: People) -> Response:
    people.cancel_card(browser.owner_id, browser.browser_id, person_id)
    return Response(status_code=204)


@v1.post("/people/{person_id}/permissions", tags=["people"], response_model=Permission, status_code=201)
def give_permission(person_id: PersonId, body: PermissionCreate, _: ZoneEditor, browser: Browser, people: People) -> Permission:
    return people.permit(browser.owner_id, browser.browser_id, person_id, body)


@v1.post("/people/{person_id}/permissions/{permission_id}/revoke", tags=["people"], response_model=Permission)
def revoke_permission(person_id: PersonId, permission_id: PermissionId, _: ZoneEditor, browser: Browser, people: People) -> Permission:
    return people.revoke(browser.owner_id, browser.browser_id, person_id, permission_id)


@v1.get("/identity", tags=["people"], response_model=IdentityList)
def list_identity(browser: Browser, people: People,
                  ids: Annotated[str, Query(max_length=3000, pattern=r"^inc_[0-9a-f]{24}(,inc_[0-9a-f]{24}){0,99}$")]) -> IdentityList:
    """Identity status of up to 100 of this browser's incidents. Incidents outside the pilot are left out."""
    return IdentityList(items=people.identities(browser.owner_id, ids.split(",")))


@v1.post("/incidents/{incident_id}/identity/review", tags=["people"], response_model=IncidentIdentity)
def review_identity(incident_id: str, body: ReviewRequest, browser: Browser, people: People) -> IncidentIdentity:
    """The operator's own look at the snapshot: is this the person on the card? Any answer but "same person" makes the
    incident "not confirmed"."""
    return people.review(browser.owner_id, browser.browser_id, incident_id, body.verdict)


def _session_owner(source: IngestSource) -> str:
    if source.owner_id is None:
        raise ApiError(403, "session_required", "Registered People works only with a monitoring session.")
    return source.owner_id


@v1.get("/worker/cameras/{camera_id}/check-in", tags=["worker"], response_model=WorkerCheckinPoint)
def worker_checkin_point(camera_id: CameraId, source: Ingest, people: People) -> WorkerCheckinPoint:
    return people.worker_point(source.owner_id, camera_id)


@v1.post("/worker/cameras/{camera_id}/check-ins", tags=["worker"], status_code=204)
def worker_checkin(camera_id: CameraId, body: CheckinReport, source: Ingest, people: People) -> Response:
    """A card read at the check-in spot. The answer never says whose card it is."""
    people.record_checkin(_session_owner(source), camera_id, body)
    return Response(status_code=204)


@v1.post("/worker/cameras/{camera_id}/entries", tags=["worker"], status_code=204)
def worker_entry(camera_id: CameraId, body: EntryReport, source: Ingest, people: People, hub: Hub) -> Response:
    """How an entry links to a check-in. Sent after the event, which has already alerted."""
    owner = _session_owner(source)
    incident_id = people.record_entry(owner, camera_id, body)
    if incident_id:
        hub.publish("identity", {"incident_id": incident_id}, owner_id=owner)
    return Response(status_code=204)
