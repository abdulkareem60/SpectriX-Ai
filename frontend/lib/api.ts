import type { ApiErrorBody, Incident, IncidentList, IncidentStatus, ReviewOutcome } from "@/types/incident";
import type { AuditEntry, FaceTemplate, IncidentIdentity, Permission, PermissionInput, Person, Role, Site, Verdict } from "@/types/people";
import type { Zone } from "@/types/zone";
import { browserProof, PROOF_HEADER, recoverFromProofError } from "./browserKey";
import { API_BASE_URL } from "./config";

/**
 * Why a request failed. The UI shows a different message for each, and never treats a failure as success.
 * - config: NEXT_PUBLIC_API_BASE_URL is not set
 * - network: the API could not be reached (stopped, wrong URL, or blocked by CORS)
 * - unauthenticated: 401, the user must sign in (again)
 * - forbidden: 403, signed in but the account's role is not allowed
 * - server: any other error status from the API
 * - bad_response: the API answered 2xx with something that is not the expected shape
 */
export type ApiErrorKind = "config" | "network" | "unauthenticated" | "forbidden" | "server" | "bad_response";

const RETRY = "Something went wrong. Try again in a moment.";
const MESSAGES: Record<ApiErrorKind, string> = {
  config: "SpectriX Ai isn’t set up on this site yet. Contact your administrator.",
  network: "We can’t reach SpectriX Ai. Check your connection and try again.",
  unauthenticated: "Your session has ended. Sign in again to continue.",
  forbidden: "Your account doesn’t have access to this. Ask your administrator.",
  server: RETRY,
  bad_response: RETRY,
};
const STATUS_MESSAGES: Record<number, string> = {
  404: "This is no longer available.",
  409: "This was changed by someone else. Reload and try again.",
  422: "Some details weren’t accepted. Check them and try again.",
  429: "Too many requests. Wait a moment and try again.",
  503: "SpectriX Ai is temporarily unavailable. Try again in a moment.",
};

/** Server refusals that need their own words: the plain status text would hide what is wrong. */
const CODE_MESSAGES: Record<string, string> = {
  storage_limit_reached: "SpectriX Ai’s database has reached its usage limit, so nothing can be loaded or saved, new alerts included. It resets by itself; try again later.",
  storage_unavailable: "SpectriX Ai can’t reach its database right now. Try again in a few minutes.",
};

/** `message` is written for operators and safe to show. `detail` is for developers: never put it on the page. */
export class ApiError extends Error {
  constructor(
    public readonly kind: ApiErrorKind,
    public readonly detail: string,
    public readonly status?: number,
    public readonly code?: string,
  ) {
    super((code && CODE_MESSAGES[code]) || (kind === "server" && status && STATUS_MESSAGES[status]) || MESSAGES[kind]);
    this.name = "ApiError";
  }
}

/** Any failure as an ApiError, so every view has a message an operator can act on. */
export const toApiError = (err: unknown): ApiError =>
  err instanceof ApiError ? err : new ApiError("server", err instanceof Error ? err.message : "Unknown error.");

function isErrorBody(value: unknown): value is ApiErrorBody {
  const err = (value as ApiErrorBody | null)?.error;
  return typeof err?.code === "string" && typeof err?.message === "string";
}

type RequestInit_ = { token?: string; signal?: AbortSignal; accept?: string; method?: "GET" | "POST" | "PUT" | "DELETE"; json?: unknown; body?: Blob };

const PROOF_ERRORS = new Set(["browser_proof_expired", "browser_not_registered", "browser_forgotten"]);

/**
 * Sends a request (GET unless stated) to the API. Throws ApiError("config" | "network"); HTTP errors are left to the caller.
 * Signed-in requests also carry this browser's proof (lib/browserKey.ts): monitoring data belongs to one browser
 * profile. A proof refused for this computer's clock, or for a key the API no longer knows, is fixed and sent once more.
 */
async function send(path: string, init: RequestInit_ = {}, retried = false): Promise<Response> {
  if (!API_BASE_URL) {
    throw new ApiError("config", "The API address is not configured. Set NEXT_PUBLIC_API_BASE_URL in frontend/.env.local.");
  }
  const url = `${API_BASE_URL}${path}`;
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { Accept: init.accept ?? "application/json" };
  if (init.json !== undefined) headers["Content-Type"] = "application/json";
  else if (init.body) headers["Content-Type"] = init.body.type || "application/octet-stream";
  let res: Response;
  try {
    if (init.token) {
      const token = init.token;
      headers.Authorization = `Bearer ${token}`;
      headers[PROOF_HEADER] = await browserProof(async () => token, method, url);
    }
    res = await fetch(url, {
      method,
      headers,
      body: init.json === undefined ? init.body : JSON.stringify(init.json),
      cache: "no-store",
      signal: init.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(
      "network",
      `Cannot reach the API at ${API_BASE_URL}. Check that it is running and that CORS_ORIGINS allows this site.`,
    );
  }
  if (res.status === 401 && init.token && !retried) {
    const body: unknown = await res.clone().json().catch(() => undefined);
    if (isErrorBody(body) && PROOF_ERRORS.has(body.error.code) && (await recoverFromProofError(body))) return send(path, init, true);
  }
  return res;
}

/** Maps a non-2xx response (with its parsed body, if any) to an ApiError. */
function errorFrom(res: Response, body: unknown): ApiError {
  const code = isErrorBody(body) ? body.error.code : undefined;
  const message = isErrorBody(body) ? body.error.message : `The API returned HTTP ${res.status}.`;
  if (res.status === 401) return new ApiError("unauthenticated", message, 401, code);
  if (res.status === 403) return new ApiError("forbidden", message, 403, code);
  return new ApiError("server", message, res.status, code);
}

async function request(path: string, init: RequestInit_ = {}): Promise<unknown> {
  const res = await send(path, init);
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) throw errorFrom(res, body);
  if (body === undefined) throw new ApiError("bad_response", "The API returned a response that is not JSON.", res.status);
  return body;
}

export type HealthResult = { ok: true } | { ok: false; error: ApiError };

/** GET /health (no sign-in). ok only when the API answers 200 and its storage check passes. */
export async function checkHealth(signal?: AbortSignal): Promise<HealthResult> {
  try {
    const body = (await request("/health", { signal })) as { status?: unknown } | null;
    if (body?.status !== "ok") return { ok: false, error: new ApiError("bad_response", "Unexpected health response.") };
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) return { ok: false, error: err };
    throw err;
  }
}

export interface IncidentQuery {
  status?: IncidentStatus;
  camera_id?: string;
  occurred_from?: string; // RFC 3339 with offset, inclusive
  occurred_to?: string; // RFC 3339 with offset, inclusive
  limit?: number; // 1–100, API default 25
  cursor?: string | null;
}

/** GET /v1/incidents (operator ID token required). Newest first, paged with next_cursor. */
export async function listIncidents(token: string, query: IncidentQuery = {}, signal?: AbortSignal): Promise<IncidentList> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.camera_id) params.set("camera_id", query.camera_id);
  if (query.occurred_from) params.set("occurred_from", query.occurred_from);
  if (query.occurred_to) params.set("occurred_to", query.occurred_to);
  if (query.limit) params.set("limit", String(query.limit));
  if (query.cursor) params.set("cursor", query.cursor);
  const qs = params.toString();

  const body = (await request(`/v1/incidents${qs ? `?${qs}` : ""}`, { token, signal })) as Partial<IncidentList> | null;
  if (!body || !Array.isArray(body.items)) {
    throw new ApiError("bad_response", "The incident list from the API is not in the expected {items, next_cursor} shape.");
  }
  return { items: body.items, next_cursor: typeof body.next_cursor === "string" ? body.next_cursor : null };
}

/** GET /v1/incidents/{id} (operator ID token required). */
export async function getIncident(token: string, incidentId: string, signal?: AbortSignal): Promise<Incident> {
  return (await request(`/v1/incidents/${encodeURIComponent(incidentId)}`, { token, signal })) as Incident;
}

/**
 * POST /v1/incidents/{id}/acknowledge (operator ID token required). The API records who and when. Repeating it is
 * harmless: the first acknowledgement and its note are kept, so use the returned incident, not what was sent.
 */
/** Records an operator's answer for an incident (for a possible weapon: is it one?). "unreviewed" takes it back. */
export async function reviewIncident(token: string, incidentId: string, outcome: ReviewOutcome): Promise<Incident> {
  const body = (await request(`/v1/incidents/${encodeURIComponent(incidentId)}/review`, { token, method: "POST", json: { outcome } })) as Partial<Incident> | null;
  if (body?.id !== incidentId || body.review_outcome !== outcome) throw new ApiError("bad_response", "The API did not confirm the review.");
  return body as Incident;
}

export async function acknowledgeIncident(token: string, incidentId: string, note: string): Promise<Incident> {
  const body = (await request(`/v1/incidents/${encodeURIComponent(incidentId)}/acknowledge`, {
    token,
    method: "POST",
    json: { note: note.trim() || null },
  })) as Partial<Incident> | null;
  if (body?.id !== incidentId || body.status !== "acknowledged") {
    throw new ApiError("bad_response", "The API did not confirm the acknowledgement.");
  }
  return body as Incident;
}

/** GET /v1/cameras/{id}/zones (operator ID token required): every current zone on the camera, enabled or not. */
export async function listZones(token: string, cameraId: string, signal?: AbortSignal): Promise<Zone[]> {
  const body = (await request(`/v1/cameras/${encodeURIComponent(cameraId)}/zones`, { token, signal })) as { zones?: unknown } | null;
  if (!Array.isArray(body?.zones)) throw new ApiError("bad_response", "The zone list from the API is not in the expected shape.");
  return body.zones as Zone[];
}

/**
 * PUT /v1/cameras/{id}/zones/{zoneId} (supervisor or admin). `version` must be 1 for a new zone, or the loaded version
 * plus one; anything else is refused with code "version_conflict", so nobody overwrites another person's change.
 */
export async function saveZone(token: string, zone: Zone): Promise<Zone> {
  const path = `/v1/cameras/${encodeURIComponent(zone.camera_id)}/zones/${encodeURIComponent(zone.zone_id)}`;
  const body = (await request(path, { token, method: "PUT", json: zone })) as Partial<Zone> | null;
  if (body?.zone_id !== zone.zone_id || body.version !== zone.version) throw new ApiError("bad_response", "The API did not confirm the saved zone.");
  return body as Zone;
}

export type CameraPreviewResult =
  | { kind: "waiting" }
  | { kind: "frame"; image: Blob; ageSeconds: number; capturedAt: string | null; cameraId: string };

/**
 * GET /v1/cameras/{id}/preview (operator ID token required): the latest preview JPEG the worker sent.
 * "waiting" means no frame has arrived yet. ageSeconds is measured by the API's clock, so staleness does
 * not depend on this computer's clock. The browser only ever gets JPEG frames, never a camera URL.
 */
export async function fetchCameraPreview(token: string, cameraId: string, signal?: AbortSignal): Promise<CameraPreviewResult> {
  const res = await send(`/v1/cameras/${encodeURIComponent(cameraId)}/preview`, { token, signal, accept: "image/jpeg" });
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => undefined);
    if (res.status === 404 && isErrorBody(body) && body.error.code === "preview_not_available") return { kind: "waiting" };
    throw errorFrom(res, body);
  }
  const age = Number(res.headers.get("X-Preview-Age-Seconds"));
  if (!res.headers.get("Content-Type")?.startsWith("image/jpeg") || !Number.isFinite(age)) {
    throw new ApiError("bad_response", "The camera preview from the API is not a JPEG with an age header.");
  }
  return {
    kind: "frame",
    image: await res.blob(),
    ageSeconds: age,
    capturedAt: res.headers.get("X-Captured-At"),
    cameraId: res.headers.get("X-Camera-Id") ?? cameraId,
  };
}

/** Where to play a camera's live video: GET /v1/cameras/{id}/live. null when none is configured (use the preview). */
export async function fetchLiveVideo(token: string, cameraId: string, signal?: AbortSignal): Promise<{ url: string } | null> {
  const res = await send(`/v1/cameras/${encodeURIComponent(cameraId)}/live`, { token, signal });
  const body: unknown = await res.json().catch(() => undefined);
  if (res.status === 404 && isErrorBody(body) && body.error.code === "live_not_configured") return null;
  if (!res.ok) throw errorFrom(res, body);
  const url = (body as { url?: unknown } | undefined)?.url;
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) throw new ApiError("bad_response", "The live video address from the API is not valid.");
  return { url };
}

/** An alert snapshot by its evidence URI (evidence/<camera>/<event>.jpg). null while it is not uploaded (yet). */
export async function fetchEvidence(token: string, uri: string, signal?: AbortSignal): Promise<Blob | null> {
  if (!/^evidence\/[a-z0-9][a-z0-9_-]{0,63}\/[0-9a-f-]{36}\.jpg$/.test(uri)) return null;
  const res = await send(`/v1/${uri}`, { token, signal, accept: "image/jpeg" });
  if (res.status === 404) return null;
  if (!res.ok) throw errorFrom(res, await res.json().catch(() => undefined));
  return res.blob();
}

/** GET /v1/push/config: the key to subscribe with, or null when the server has no notifications. */
/**
 * A one-time code (10 minutes) that lets ANOTHER device, such as the phone that sends a camera, share this browser's
 * monitoring. Only give it to a device you use yourself: that device then sees this browser's cameras and incidents.
 */
export async function createDeviceLink(token: string): Promise<{ link_code: string; expires_at: string }> {
  const body = (await request("/v1/browsers/links", { token, method: "POST" })) as { link_code?: unknown; expires_at?: unknown };
  if (typeof body.link_code !== "string" || typeof body.expires_at !== "string") {
    throw new ApiError("bad_response", "The API returned an unexpected device code.");
  }
  return { link_code: body.link_code, expires_at: body.expires_at };
}

export async function fetchPushKey(token: string): Promise<string | null> {
  const body = (await request("/v1/push/config", { token })) as { public_key?: unknown } | null;
  return typeof body?.public_key === "string" ? body.public_key : null;
}

async function command(path: string, init: RequestInit_): Promise<void> {
  const res = await send(path, init);
  if (!res.ok) throw errorFrom(res, await res.json().catch(() => undefined));
}

export const savePush = (token: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) => command("/v1/push/subscription", { token, method: "PUT", json: sub });
export const removePush = (token: string, endpoint: string) => command("/v1/push/subscription/remove", { token, method: "POST", json: { endpoint } });
export const sendTestPush = (token: string, endpoint: string) => command("/v1/push/test", { token, method: "POST", json: { endpoint } });

/** POST to the API's live-monitoring controls (/v1/live/...). Errors are ApiError; `detail` holds the API's message. */
export const livePost = (token: string, path: string, json: unknown = {}) => request(`/v1/live/${path}`, { token, method: "POST", json });

// ------------------------------------------------------------------ Registered People (backend/app/schemas/people.py)
export async function listPeople(token: string): Promise<Person[]> {
  const body = (await request("/v1/people", { token })) as { items?: Person[] } | null;
  if (!Array.isArray(body?.items)) throw new ApiError("bad_response", "The people list from the API is not in the expected shape.");
  return body.items;
}
const person = (id: string, path = "") => `/v1/people/${encodeURIComponent(id)}${path}`;
const CONSENT = { adult: true, consent: true };
export const registerPerson = (token: string, display_name: string, role: Role, notice_version: string, test_identity: boolean) =>
  request("/v1/people", { token, method: "POST", json: { display_name, role, notice_version, test_identity, ...CONSENT } }) as Promise<Person>;
export const deletePerson = (token: string, id: string) => request(person(id), { token, method: "DELETE" }) as Promise<Person>;
/** One photo of the person alone, facing the camera. The API finds the face and keeps a template, not the photo. */
export const enrolFace = (token: string, id: string, photo: Blob) => request(person(id, "/faces"), { token, method: "POST", body: photo }) as Promise<FaceTemplate>;
export const removeFace = (token: string, id: string, faceId: string) => command(person(id, `/faces/${encodeURIComponent(faceId)}`), { token, method: "DELETE" });
export const givePermission = (token: string, id: string, p: PermissionInput) => request(person(id, "/permissions"), { token, method: "POST", json: p }) as Promise<Permission>;
export const revokePermission = (token: string, id: string, permission: string) =>
  request(person(id, `/permissions/${encodeURIComponent(permission)}/revoke`), { token, method: "POST" }) as Promise<Permission>;
export const getSite = (token: string) => request("/v1/people/site", { token }) as Promise<Site>;
export const saveSite = (token: string, time_zone: string) => request("/v1/people/site", { token, method: "PUT", json: { time_zone } }) as Promise<Site>;
export async function peopleAudit(token: string): Promise<AuditEntry[]> {
  const body = (await request("/v1/people/audit", { token })) as { items?: AuditEntry[] } | null;
  return Array.isArray(body?.items) ? body.items : [];
}

/** A small private image (an enrolled face, or the face the camera saw). null when there is none. */
async function privateImage(token: string, path: string, signal?: AbortSignal): Promise<Blob | null> {
  const res = await send(path, { token, signal, accept: "image/jpeg" });
  if (res.status === 404) return null;
  if (!res.ok) throw errorFrom(res, await res.json().catch(() => undefined));
  return res.blob();
}
export const enrolledFaceImage = (token: string, id: string, faceId: string, signal?: AbortSignal) =>
  privateImage(token, person(id, `/faces/${encodeURIComponent(faceId)}/image`), signal);
export const referenceFaceImage = (token: string, incidentId: string, signal?: AbortSignal) =>
  privateImage(token, `/v1/incidents/${encodeURIComponent(incidentId)}/identity/reference`, signal);
export const seenFaceImage = (token: string, incidentId: string, eventId: string, signal?: AbortSignal) =>
  privateImage(token, `/v1/incidents/${encodeURIComponent(incidentId)}/identity/faces/${encodeURIComponent(eventId)}`, signal);

/** GET /v1/identity: identity notes of up to 100 of this browser's incidents; incidents without one are left out. */
export async function listIdentities(token: string, ids: string[], signal?: AbortSignal): Promise<IncidentIdentity[]> {
  if (!ids.length) return [];
  const body = (await request(`/v1/identity?ids=${ids.join(",")}`, { token, signal })) as { items?: IncidentIdentity[] } | null;
  return Array.isArray(body?.items) ? body.items : [];
}
/** One incident's note with review detail (the closest registered person of an uncertain match). null: no note. */
export async function incidentIdentity(token: string, incidentId: string, signal?: AbortSignal): Promise<IncidentIdentity | null> {
  try {
    return (await request(`/v1/incidents/${encodeURIComponent(incidentId)}/identity`, { token, signal })) as IncidentIdentity;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}
export const reviewIdentity = (token: string, incidentId: string, verdict: Verdict) =>
  request(`/v1/incidents/${encodeURIComponent(incidentId)}/identity/review`, { token, method: "POST", json: { verdict } }) as Promise<IncidentIdentity>;
