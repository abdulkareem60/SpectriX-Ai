// Live monitoring with LiveKit + one Modal GPU (see live/README.md). Monitoring is private to this browser profile:
// the API checks the sign-in and this browser's key, then hands out LiveKit passes for this browser's own room and
// starts or stops the GPU for it. Video goes browser -> LiveKit -> this browser's viewers and the GPU; boxes and
// alerts come back from the GPU worker only (LiveKit refuses data from everyone else).

import { TrackEvent, type RemoteVideoTrack } from "livekit-client";
import { ApiError, livePost } from "./api";
import { MONITORED_CAMERA, type CameraInfo } from "./cameras";

/** The Modal service (only its clock is read here), or "" when live monitoring is not set up on this site (the dashboard then hides it). */
export const LIVE_CONTROL_URL = (process.env.NEXT_PUBLIC_LIVE_CONTROL_URL ?? "").trim().replace(/\/+$/, "");

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Dashboard cameras a phone or laptop can send as: "id|Name|Area,id|Name|Area". Zones and incidents belong to these
 * IDs. Must match CAMERAS in live/app.py. Defaults to the monitored camera only.
 */
export const LIVE_CAMERAS: CameraInfo[] = (() => {
  const raw = (process.env.NEXT_PUBLIC_LIVE_CAMERAS ?? "").trim();
  const list = raw
    .split(",")
    .map((item, i) => {
      const [id, name, area] = item.split("|").map((s) => s.trim());
      return ID.test(id ?? "") ? { id, code: id === MONITORED_CAMERA?.id ? MONITORED_CAMERA.code : `LIVE ${i + 1}`, name: name || id, area: area || "Live" } : null;
    })
    .filter((c): c is CameraInfo => c !== null);
  return list.length ? list : MONITORED_CAMERA ? [MONITORED_CAMERA] : [];
})();

export const liveCamera = (id: string): CameraInfo | undefined => LIVE_CAMERAS.find((c) => c.id === id);

/** The dashboard camera a LiveKit participant sends as (`<camera>.<who>-<device>`), or null for viewers and the worker. */
export function cameraOf(identity: string): string | null {
  const [cam, rest] = identity.split(".", 2);
  return rest !== undefined && liveCamera(cam) ? cam : null;
}

/** This browser's own ID, kept in localStorage, so a laptop and a phone signed in with one account stay apart. */
export function deviceId(): string {
  try {
    let d = localStorage.getItem("spectrix-device");
    if (!d || !/^[a-f0-9]{6}$/.test(d)) {
      d = [...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("spectrix-device", d);
    }
    return d;
  } catch {
    return "";
  }
}

export type LiveState =
  | "off"
  | "starting"
  | "waiting"
  | "monitoring"
  | "reconnecting"
  | "stopping"
  | "failed"
  | "limit"
  | "busy"; // another browser's session holds the GPU

export interface SessionState {
  state: LiveState;
  text: string;
  id?: string;
  /** How often each camera of this monitoring was asked to stop ("*": all of them). See lib/station.ts. */
  stops?: Record<string, number>;
}

export interface JoinPass {
  url: string;
  token: string;
  identity: string;
}

export class LiveControlError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "LiveControlError";
  }
}

async function call<T>(path: string, token: string, body: unknown = {}): Promise<T> {
  try {
    return (await livePost(token, path, body)) as T;
  } catch (e) {
    if (!(e instanceof ApiError)) throw new LiveControlError("We can’t reach live monitoring. Check your connection and try again.");
    // These answers are written for the person using the page (for example "Another device is already sending this camera").
    const own = e.code === "live_refused" || e.code === "live_disabled" || e.code === "live_unavailable";
    throw new LiveControlError(own ? e.detail : e.message, e.status);
  }
}

export const getSession = (token: string) => call<SessionState>("state", token);
export const startSession = (token: string) => call<SessionState>("start", token);
export const stopSession = (token: string) => call<SessionState>("stop", token);
/** Asks the device sending `camera` (every camera when "") to stop; stopping every camera also stops detection. */
export const stopCameras = (token: string, camera = "") => call<SessionState>("cameras/stop", token, { camera });
/** A pass to watch this browser's room (no camera) or to send this device's camera as the given dashboard camera. */
export const joinRoom = (token: string, camera?: string) => call<JoinPass>("join", token, { device: deviceId(), camera: camera ?? "" });

/** Device clocks differ: delays are measured against the control service's clock. */
export async function serverOffset(): Promise<number> {
  let best: { rtt: number; offset: number } | null = null;
  for (let i = 0; i < 5; i++) {
    const a = Date.now();
    const r = await fetch(`${LIVE_CONTROL_URL}/api/time`, { cache: "no-store" }).catch(() => null);
    const b = Date.now();
    const now = r && r.ok ? ((await r.json()) as { now: number }).now : null;
    if (now !== null && (!best || b - a < best.rtt)) best = { rtt: b - a, offset: now - (a + b) / 2 };
  }
  return best?.offset ?? 0;
}

// ------------------------------------------------------------------ boxes for the exact picture on screen

/** [track_id, x1, y1, x2, y2 (fractions of the picture), score, in_zone] */
export type Person = [number, number, number, number, number, number, number];
export interface BoxFrame {
  c: string;
  f: number;
  /** capture time of the analysed picture, microseconds */
  t: number;
  p: Person[];
}

/** Reads the capture time the sending browser stamped on each picture. */
export class FrameClock {
  private rtp?: number;
  constructor(private readonly track: RemoteVideoTrack) {
    track.on(TrackEvent.TimeSyncUpdate, ({ rtpTimestamp }: { rtpTimestamp: number }) => {
      this.rtp = rtpTimestamp;
    });
  }
  /** Capture time in microseconds, or 0 when the picture carries no label. */
  capturedAt(rtpTimestamp?: number): number {
    const ts = rtpTimestamp ?? this.rtp;
    if (ts === undefined) return 0;
    const md = this.track.lookupFrameMetadata({ rtpTimestamp: ts });
    return md ? Number(md.userTimestamp) : 0;
  }
}

const SAME_MS = 12; // two sizes of the same picture are labelled a few ms apart; pictures are at least 33 ms apart
const BETWEEN_MS = 250;
const HOLD_MS = 250;

/**
 * exact: detected on this picture. between: blended from the analysed pictures before and after. held: newest known
 * boxes. Display only, never used for alerts. `list` is sorted by capture time.
 */
export function boxesFor(list: BoxFrame[], ts: number): { kind: "exact" | "between" | "held" | "none"; people: Person[] | null } {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t < ts) lo = mid + 1;
    else hi = mid;
  }
  const next = list[lo];
  const prev = list[lo - 1];
  const dn = next ? (next.t - ts) / 1000 : Infinity;
  const dp = prev ? (ts - prev.t) / 1000 : Infinity;
  if (Math.min(dn, dp) <= SAME_MS) return { kind: "exact", people: (dn < dp ? next : prev).p };
  if (dn + dp <= BETWEEN_MS) {
    const a = dp / (dn + dp);
    const after = new Map(next.p.map((p) => [p[0], p]));
    return {
      kind: "between",
      people: prev.p.map((p) => {
        const n = after.get(p[0]);
        return n ? ([p[0], p[1] + a * (n[1] - p[1]), p[2] + a * (n[2] - p[2]), p[3] + a * (n[3] - p[3]), p[4] + a * (n[4] - p[4]), p[5], p[6]] as Person) : p;
      }),
    };
  }
  if (dp <= HOLD_MS) return { kind: "held", people: prev.p };
  return { kind: "none", people: null };
}

/** Keeps boxes sorted by capture time (lossy messages can arrive out of order) and bounded. */
export function insertBoxes(list: BoxFrame[], m: BoxFrame) {
  let i = list.length;
  while (i && list[i - 1].t > m.t) i--;
  list.splice(i, 0, m);
  if (list.length > 90) list.splice(0, 30);
}
