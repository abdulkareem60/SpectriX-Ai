// One device sending its camera into this browser's private monitoring: the laptop's own camera on the dashboard, or
// a linked phone on /camera. Both use this controller, so they behave and word things the same way.
//
// Detection (the paid GPU session) is started only after the camera is allowed, the picture is arriving here, the
// video is connected and its frames are actually being sent. If frames stop later, the GPU's own limits apply (it
// stops 2 minutes after the last camera). A stop asked for on another device arrives with the usual state check.

import { useSyncExternalStore } from "react";
import {
  ConnectionState,
  createLocalVideoTrack,
  DisconnectReason,
  type LocalVideoTrack,
  type RemoteParticipant,
  Room,
  RoomEvent,
  Track,
} from "livekit-client";
import { type BoxFrame, cameraOf, getSession, insertBoxes, joinRoom, LIVE_CAMERAS, liveCamera, LiveControlError, serverOffset, type SessionState, startSession, stopSession } from "./liveControl";
import { detectionFor, type Detection } from "./cameraState";
import { countPeople } from "./peopleCount";

export const WORKER = "monitor"; // the only participant whose boxes, alerts and status are believed

function frameMetadataWorker(): Worker | undefined {
  try {
    return new Worker(new URL("livekit-client/frame-metadata-worker", import.meta.url), { type: "module" });
  } catch {
    return undefined; // boxes then follow the newest detection instead of the exact picture
  }
}

/**
 * `adaptive`: LiveKit pauses video for elements that are not on screen. The dashboard turns it off, so a camera below
 * the fold still counts as delivering pictures and is not reported as "No picture".
 */
export function newRoom(adaptive = true): Room {
  const worker = frameMetadataWorker();
  return new Room({ adaptiveStream: adaptive, dynacast: true, ...(worker ? { frameMetadata: { worker } } : {}) });
}

export type Facing = "user" | "environment";
export type Phase = "idle" | "asking" | "connecting" | "checking" | "live" | "paused" | "reconnecting" | "stopped" | "error";

export interface StationView {
  phase: Phase;
  camera: string;
  /** One sentence for the person, or "". */
  message: string;
  detection: Detection;
  /** When detection began starting (ms), for "Starting detection · 0:42". */
  startingSince: number | null;
  /** When the detection session stops at the latest (ms), if known. */
  endsAt: number | null;
  peopleInView: number | null;
  /** The camera's track while it is on, for the preview. */
  track: LocalVideoTrack | null;
  stoppedRemotely: boolean;
}

const IDLE: StationView = { phase: "idle", camera: "", message: "", detection: "off", startingSince: null, endsAt: null, peopleInView: null, track: null, stoppedRemotely: false };

const POLL_MS = 3000;
const RETRIES = 5;

/** The browser's camera errors, in words a person can act on (MDN: getUserMedia exceptions). */
export function cameraErrorMessage(e: unknown): string {
  const name = e instanceof Error ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera access is blocked for this site. In the address bar, open this site’s settings and set Camera to Allow. Then select Start monitoring again.";
  if (name === "NotReadableError" || name === "AbortError") return "Another app is using the camera. Close it, then select Start monitoring again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found for that choice. Try the other lens, or check that a camera is connected.";
  return "The camera couldn’t be turned on. Try again.";
}

/** "Stops in 52 min at the latest" in the session text, as a time. */
export function endsAtFrom(s: SessionState | null, now = Date.now()): number | null {
  const m = s?.text.match(/Stops in (\d+) min/);
  return m ? now + Number(m[1]) * 60_000 : null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type FrameStats = { totalFrames?: number };
const cameraFrames = (track: LocalVideoTrack) => (track.mediaStreamTrack as MediaStreamTrack & { stats?: FrameStats }).stats?.totalFrames;

/**
 * Waits until the camera gives a few pictures on this device. Uses the camera track's own frame count where the
 * browser has it (it counts also while the page is hidden), else frame callbacks on a video element.
 */
async function picturesArrive(track: LocalVideoTrack, timeoutMs = 6000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  const first = cameraFrames(track);
  if (typeof first === "number") {
    while (Date.now() < until) {
      await sleep(150);
      if ((cameraFrames(track) ?? first) - first >= 3) return true;
    }
    return false;
  }
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  track.attach(v);
  try {
    await v.play().catch(() => undefined);
    const rv = v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    if (rv.requestVideoFrameCallback) {
      let frames = 0;
      const count = () => {
        frames++;
        if (frames < 3) rv.requestVideoFrameCallback?.(count);
      };
      rv.requestVideoFrameCallback(count);
      while (frames < 3 && Date.now() < until) await sleep(100);
      return frames >= 3;
    }
    while (!v.videoWidth && Date.now() < until) await sleep(100);
    return v.videoWidth > 0;
  } finally {
    track.detach(v);
  }
}

const framesSent = async (track: LocalVideoTrack) => (await track.getSenderStats().catch(() => [])).reduce((n, s) => n + (s.framesSent ?? 0), 0);

/** Waits until the published video's frames are really leaving this device (the sender's count keeps going up). */
async function framesLeaving(track: LocalVideoTrack, timeoutMs = 10_000): Promise<boolean> {
  const first = await framesSent(track);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await sleep(500);
    if ((await framesSent(track)) >= first + 5) return true;
  }
  return false;
}

type Stops = Record<string, number>;
type StateWithStops = SessionState & { stops?: Stops };

export class CameraStation {
  private view: StationView = IDLE;
  private listeners = new Set<() => void>();
  private room: Room | null = null;
  private track: LocalVideoTrack | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private baseline: Stops = {};
  private ending = false;
  private wake: { release: () => Promise<void> } | null = null;
  private analysedAt = 0;
  private boxes: BoxFrame[] = [];
  private facing: Facing = "user";

  constructor(
    private readonly getToken: () => Promise<string>,
    /** On a 409 ("another device is already sending this camera"), try the next free camera instead of failing. */
    private readonly autoCamera = true,
  ) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  snapshot = () => this.view;

  private set(patch: Partial<StationView>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((l) => l());
  }

  get busy() {
    return ["asking", "connecting", "checking"].includes(this.view.phase);
  }
  get on() {
    return ["live", "paused", "reconnecting"].includes(this.view.phase);
  }

  /** Turns the camera on, connects it, checks frames, then starts detection if nobody else in this monitoring has. */
  async start(camera: string, facing: Facing) {
    if (this.busy || this.on) return;
    this.facing = facing;
    this.ending = false;
    this.set({ ...IDLE, phase: "asking", camera, message: "Allow the camera when your browser asks." });
    let track: LocalVideoTrack;
    try {
      track = await createLocalVideoTrack({ facingMode: facing, resolution: { width: 1280, height: 720, frameRate: 30 } });
    } catch (e) {
      return this.fail(cameraErrorMessage(e));
    }
    this.track = track;
    this.set({ track, message: "Checking the picture…" });
    if (!(await picturesArrive(track))) return this.fail("The camera is on but isn’t giving a picture. Close other apps that use it, then try again.");

    this.set({ phase: "connecting", message: "Connecting…" });
    try {
      this.baseline = ((await getSession(await this.getToken())) as StateWithStops).stops ?? {};
      camera = await this.connect(camera);
    } catch (e) {
      return this.fail(e instanceof LiveControlError ? e.message : "Couldn’t connect. Check this device’s internet, then try again.");
    }
    this.set({ phase: "checking", camera, message: "Checking that video is arriving…" });
    if (!(await framesLeaving(track))) return this.fail("Video isn’t getting through. Check this device’s internet, then try again.");

    this.set({ phase: "live", message: "" });
    document.addEventListener("visibilitychange", this.onVisibility);
    void this.keepAwake();
    this.poll = setInterval(() => void this.refresh(), POLL_MS);
    await this.refresh();
    await this.ensureDetection();
  }

  /** Joins this browser's room as `camera` (or the next free camera) and publishes the track. Returns the camera used. */
  private async connect(camera: string): Promise<string> {
    const order = this.autoCamera ? [camera, ...LIVE_CAMERAS.map((c) => c.id).filter((id) => id !== camera)] : [camera];
    let lastError: unknown = null;
    for (const cam of order) {
      try {
        const pass = await joinRoom(await this.getToken(), cam);
        const room = newRoom();
        this.wire(room);
        this.room = room;
        try {
          await room.connect(pass.url, pass.token);
          await room.localParticipant.publishTrack(this.track as LocalVideoTrack, {
            source: Track.Source.Camera,
            videoCodec: "vp8",
            simulcast: true,
            videoEncoding: { maxBitrate: 1_700_000, maxFramerate: 30 },
            frameMetadata: { timestamp: true, frameId: true },
          });
        } catch (e) {
          this.room = null;
          await room.disconnect().catch(() => undefined);
          throw e;
        }
        void serverOffset().then((offset) => room.localParticipant.setAttributes({ offset: String(offset), paused: "0" }).catch(() => undefined));
        if (cam !== camera) this.set({ message: `${liveCamera(camera)?.name ?? camera} is already in use, so this camera is ${liveCamera(cam)?.name ?? cam}.` });
        return cam;
      } catch (e) {
        lastError = e;
        if (!(e instanceof LiveControlError && e.status === 409)) throw e;
      }
    }
    throw lastError instanceof LiveControlError ? new LiveControlError("Every camera name is in use. Stop a camera on another device first.") : lastError;
  }

  private wire(room: Room) {
    room.on(RoomEvent.Reconnecting, () => this.view.phase === "live" && this.set({ phase: "reconnecting", message: "Connection dropped. Reconnecting…" }));
    room.on(RoomEvent.Reconnected, () => this.set({ phase: "live", message: "" }));
    room.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
      if (this.ending || this.room !== room) return;
      if (reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.ROOM_DELETED) return void this.stoppedElsewhere();
      void this.rejoin();
    });
    room.on(RoomEvent.DataReceived, (payload, who?: RemoteParticipant, _kind?, topic?: string) => {
      if (who?.identity !== WORKER) return;
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      const cam = this.view.camera;
      if (topic === "status") {
        const s = (m.cameras as Record<string, { live?: boolean; seconds_since_analysed?: number }> | undefined)?.[cam];
        if (s?.live && (s.seconds_since_analysed ?? 99) < 3) this.analysedAt = Date.now();
      } else if (topic === "boxes" && (m as unknown as BoxFrame).c === cam) {
        insertBoxes(this.boxes, m as unknown as BoxFrame);
      }
    });
  }

  /** After a dropped connection that LiveKit could not resume: a new pass, the same camera, a few tries. */
  private async rejoin() {
    const old = this.room;
    this.room = null;
    void old?.disconnect();
    for (let i = 1; i <= RETRIES && !this.ending; i++) {
      this.set({ phase: "reconnecting", message: `Connection lost. Reconnecting (try ${i} of ${RETRIES})…` });
      await sleep(4000);
      if (this.ending) return;
      try {
        if (this.track?.mediaStreamTrack.readyState === "ended") await this.track.restartTrack({ facingMode: this.facing });
        await this.connect(this.view.camera);
        this.set({ phase: "live", message: "" });
        return;
      } catch {
        /* next try */
      }
    }
    if (!this.ending) this.fail("Lost the connection. Check this device’s internet, then select Start monitoring again.");
  }

  /** Starts detection when it is off and this camera is really sending. Never only because a button was pressed. */
  async ensureDetection(): Promise<void> {
    if (this.view.phase !== "live" || !this.track) return;
    const token = await this.getToken();
    const s = await getSession(token).catch(() => null);
    if (!s || !["off", "failed"].includes(s.state)) return;
    if (!(await framesLeaving(this.track, 4000))) {
      this.set({ message: "Detection wasn’t started because no video is getting through." });
      return;
    }
    this.set({ detection: "starting", startingSince: Date.now() }); // shown at once, not after the answer
    try {
      this.apply((await startSession(token)) as StateWithStops);
    } catch (e) {
      this.set({ message: e instanceof LiveControlError ? e.message : "Detection couldn’t be started. Try again." });
    }
  }

  private async refresh() {
    if (!this.on) return;
    try {
      this.apply((await getSession(await this.getToken())) as StateWithStops);
    } catch {
      /* the next check tries again */
    }
  }

  private apply(s: StateWithStops) {
    const cam = this.view.camera;
    const stops = s.stops ?? {};
    if ((stops[cam] ?? 0) > (this.baseline[cam] ?? 0) || (stops["*"] ?? 0) > (this.baseline["*"] ?? 0)) return void this.stoppedElsewhere();
    const analysing = Date.now() - this.analysedAt < 6000;
    const detection = detectionFor(s.state, analysing);
    const counted = analysing ? countPeople(this.boxes) : null;
    this.set({
      detection,
      startingSince: detection === "starting" ? (this.view.startingSince ?? Date.now()) : null,
      endsAt: detection === "on" || detection === "connecting" ? endsAtFrom(s) : null,
      peopleInView: counted ? counted.inView : null,
    });
  }

  private onVisibility = () => {
    const room = this.room;
    if (document.visibilityState === "hidden") {
      void room?.localParticipant.setAttributes({ paused: "1" }).catch(() => undefined);
      return;
    }
    void this.resume();
  };

  /** Back on screen: get the camera going again if the browser paused it while the page was hidden. */
  private async resume() {
    const track = this.track;
    if (!track || !this.on) return;
    const stuck = track.mediaStreamTrack.readyState === "ended" || track.mediaStreamTrack.muted || track.isMuted;
    if (stuck) {
      this.set({ phase: "paused", message: "Monitoring paused while this page was hidden. Resuming…" });
      try {
        await track.restartTrack({ facingMode: this.facing });
      } catch (e) {
        return this.fail(cameraErrorMessage(e));
      }
    }
    if (await framesLeaving(track, 6000)) {
      this.set({ phase: "live", message: "" });
      void this.room?.localParticipant.setAttributes({ paused: "0" }).catch(() => undefined);
      void this.keepAwake();
    } else {
      this.set({ phase: "paused", message: "The camera is paused. Keep this page open with the screen on." });
    }
  }

  private async keepAwake() {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
      this.wake = (await nav.wakeLock?.request("screen")) ?? null;
    } catch {
      /* the device may still lock itself; the camera then pauses and resumes */
    }
  }

  /** Another device asked this camera to stop (or the room was closed for it). */
  private async stoppedElsewhere() {
    await this.teardown();
    this.set({ ...IDLE, phase: "stopped", camera: this.view.camera, stoppedRemotely: true, message: "Monitoring was stopped from the dashboard. This camera isn’t sending video." });
  }

  /** Stops this camera. If no other camera is on in this monitoring, detection stops too. */
  async stop() {
    const room = this.room;
    const others = room ? [...room.remoteParticipants.values()].some((p) => cameraOf(p.identity) && p.identity !== room.localParticipant.identity) : false;
    await this.teardown();
    this.set({ ...IDLE, phase: "stopped", camera: this.view.camera, message: "Stopped. This camera isn’t sending video." });
    if (!others) await stopSession(await this.getToken()).catch(() => undefined);
  }

  private async fail(message: string) {
    await this.teardown();
    this.set({ ...IDLE, phase: "error", camera: this.view.camera, message });
  }

  private async teardown() {
    this.ending = true;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    document.removeEventListener("visibilitychange", this.onVisibility);
    const room = this.room;
    const track = this.track;
    this.room = null;
    this.track = null;
    this.boxes = [];
    this.analysedAt = 0;
    track?.stop();
    if (room && room.state !== ConnectionState.Disconnected) await room.disconnect().catch(() => undefined);
    await this.wake?.release().catch(() => undefined);
    this.wake = null;
  }

  /** Back to the start (after an error or a stop has been read). */
  reset() {
    if (!this.on && !this.busy) this.set({ ...IDLE, camera: this.view.camera });
  }

  dispose() {
    void this.teardown();
  }
}

export function useStation(station: CameraStation): StationView {
  return useSyncExternalStore(station.subscribe, station.snapshot, () => IDLE);
}

export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
