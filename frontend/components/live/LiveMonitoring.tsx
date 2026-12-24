"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ConnectionState,
  createLocalVideoTrack,
  type LocalVideoTrack,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteVideoTrack,
  Room,
  RoomEvent,
  Track,
  TrackEvent,
} from "livekit-client";
import { Camera, CameraOff, Loader, Play, Square } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import Select from "@/components/Select";
import { quietButton, solidButton } from "@/components/StatePanel";
import { cameraTurnedOff } from "@/lib/api";
import { setLiveMonitored, setPeopleNow, usePeopleNow } from "@/lib/liveStatus";
import { countPeople, type PeopleNow } from "@/lib/peopleCount";
import { useNow } from "@/lib/time";
import {
  type BoxFrame,
  boxesFor,
  cameraOf,
  FrameClock,
  getSession,
  insertBoxes,
  joinRoom,
  LIVE_CAMERAS,
  liveCamera,
  LiveControlError,
  type Person,
  serverOffset,
  type SessionState,
  startSession,
  stopSession,
} from "@/lib/liveControl";

/** Pictures wait this long on screen so their own boxes arrive first (measured in the Phase 0 trial). */
const PLAYOUT_DELAY_S = 0.25;
const WORKER = "monitor"; // the only participant whose boxes, alerts and status are believed (LiveKit blocks others too)

interface ZoneInfo {
  id: string;
  name: string;
  points: [number, number][];
}
interface CameraStatus {
  live: boolean;
  analysed_fps: number;
  zones: ZoneInfo[];
  zones_loaded?: boolean;
  seconds_since_analysed: number;
  error: string | null;
}
interface Tile {
  camera: string;
  identity: string;
  track: RemoteVideoTrack;
}

function frameMetadataWorker(): Worker | undefined {
  try {
    return new Worker(new URL("livekit-client/frame-metadata-worker", import.meta.url), { type: "module" });
  } catch {
    return undefined; // boxes then follow the newest detection instead of the exact picture
  }
}

function newRoom(): Room {
  const worker = frameMetadataWorker();
  return new Room({ adaptiveStream: true, dynacast: true, ...(worker ? { frameMetadata: { worker } } : {}) });
}

const toneFor: Record<string, string> = {
  monitoring: "text-ui-ok",
  waiting: "text-ui-accent",
  starting: "text-ui-accent",
  stopping: "text-ui-muted",
  reconnecting: "text-ui-warn",
  failed: "text-ui-danger-text",
  limit: "text-ui-warn",
  busy: "text-ui-warn",
  off: "text-ui-muted",
};

export default function LiveMonitoring() {
  const { state: auth, getToken } = useAuth();
  const signedIn = auth.status === "signed-in";
  const [session, setSession] = useState<SessionState | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [link, setLink] = useState<"connecting" | "connected" | "reconnecting" | "disconnected">("connecting");
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [lastStatusAt, setLastStatusAt] = useState(0);
  const [analysed, setAnalysed] = useState(0); // cameras the worker was analysing at its last report
  const [alerts, setAlerts] = useState<string[]>([]);
  const statusRef = useRef<Record<string, CameraStatus>>({});
  const now = useNow();
  const boxesRef = useRef<Record<string, BoxFrame[]>>({});

  // ---------------------------------------------------------------- session state (GPU starting, monitoring, ...)
  const refresh = useCallback(async () => {
    try {
      setSession(await getSession(await getToken()));
    } catch (e) {
      setSession({ state: "failed", text: e instanceof LiveControlError ? e.message : "Live monitoring isn’t available right now." });
    }
  }, [getToken]);
  useEffect(() => {
    if (!signedIn) return;
    const first = setTimeout(() => void refresh(), 0);
    const t = setInterval(() => void refresh(), 3000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [signedIn, refresh]);

  const act = (fn: (token: string) => Promise<SessionState>) => async () => {
    setBusy(true);
    setNote("");
    try {
      setSession(await fn(await getToken()));
    } catch (e) {
      setNote(e instanceof LiveControlError ? e.message : "That didn’t work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  // ---------------------------------------------------------------- watching: every dashboard camera in the room
  useEffect(() => {
    if (!signedIn) return;
    const room = newRoom();
    let closed = false;
    const add = (track: RemoteTrack, who: RemoteParticipant) => {
      const camera = cameraOf(who.identity);
      if (track.kind !== Track.Kind.Video || !camera) return;
      setTiles((ts) => [...ts.filter((t) => t.camera !== camera), { camera, identity: who.identity, track: track as RemoteVideoTrack }]);
    };
    room.on(RoomEvent.TrackSubscribed, (track, _pub, who) => add(track, who));
    room.on(RoomEvent.TrackUnsubscribed, (track) => setTiles((ts) => ts.filter((t) => t.track !== track)));
    room.on(RoomEvent.Reconnecting, () => setLink("reconnecting"));
    room.on(RoomEvent.Reconnected, () => setLink("connected"));
    room.on(RoomEvent.Disconnected, () => !closed && setLink("disconnected"));
    room.on(RoomEvent.DataReceived, (payload, who, _kind, topic) => {
      if (who?.identity !== WORKER) return; // only the GPU worker may send boxes, alerts and status
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      if (topic === "boxes") {
        const b = m as unknown as BoxFrame;
        insertBoxes((boxesRef.current[b.c] ??= []), b);
      } else if (topic === "status") {
        statusRef.current = (m.cameras ?? {}) as Record<string, CameraStatus>;
        setLastStatusAt(Date.now());
        setAnalysed(Object.values(statusRef.current).filter((c) => c.live && c.seconds_since_analysed < 3).length);
      } else if (topic === "alert") {
        const e = m.event as { camera_id: string; zone_id: string; track_id: number };
        const name = liveCamera(e.camera_id)?.name ?? e.camera_id;
        const line = `${new Date().toLocaleTimeString()} · ${m.joined ? `Another entry on ${name}. Added to the open incident.` : `Restricted zone entry on ${name}, person #${e.track_id}. Saved to incidents.`}`;
        setAlerts((a) => [line, ...a].slice(0, 5));
      }
    });
    (async () => {
      try {
        const pass = await joinRoom(await getToken());
        if (closed) return;
        await room.connect(pass.url, pass.token);
        setLink("connected");
        for (const p of room.remoteParticipants.values())
          for (const pub of p.videoTrackPublications.values()) if (pub.track) add(pub.track, p);
      } catch (e) {
        setLink("disconnected");
        setNote(e instanceof LiveControlError ? e.message : "Live video couldn’t connect. Reload the page to try again.");
      }
    })();
    return () => {
      closed = true;
      void room.disconnect();
    };
  }, [signedIn, getToken]);

  const workerSeen = now !== null && now - lastStatusAt < 6000;
  useEffect(() => {
    setLiveMonitored(signedIn ? (workerSeen ? analysed : 0) : null);
  }, [signedIn, workerSeen, analysed]);
  // Once a second: the boxes arrive far too often to render each one.
  useEffect(() => {
    const counts: PeopleNow[] = [];
    if (signedIn && workerSeen)
      for (const [camera, s] of Object.entries(statusRef.current)) {
        const n = s.live && s.seconds_since_analysed < 3 ? countPeople(boxesRef.current[camera] ?? []) : null;
        if (n) counts.push({ camera, inView: n.inView, inZone: s.zones_loaded !== false && s.zones.length ? n.inZone : null });
      }
    setPeopleNow(counts);
  }, [signedIn, workerSeen, now]);
  useEffect(
    () => () => {
      setLiveMonitored(null);
      setPeopleNow([]);
    },
    [],
  );

  if (!signedIn) return null;
  const st = session?.state ?? "off";
  const on = !["off", "failed", "limit", "busy"].includes(st);

  return (
    <section className="min-w-0 rounded-[10px] border border-ui-line bg-ui-panel p-4 sm:p-5" aria-label="Live monitoring with phone and laptop cameras">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold leading-[21px]">Live cameras</h2>
          <p className={`mt-2 flex items-center gap-2 text-xs ${toneFor[st] ?? "text-ui-muted"}`} role="status" data-testid="live-session">
            {st === "starting" || st === "stopping" ? <Loader size={14} className="animate-spin" /> : <span className="size-1.5 rounded-full bg-current" />}
            {session ? session.text : "Checking live monitoring…"}
          </p>
          {link !== "connected" && !(link === "disconnected" && note) && (
            <p className="mt-1.5 text-xs text-ui-warn" role="status">
              {link === "connecting" ? "Connecting to live video…" : link === "reconnecting" ? "Connection to live video dropped. Reconnecting…" : "Live video disconnected. Reload the page to join again."}
            </p>
          )}
        </div>
        <div className="flex gap-2.5 max-sm:w-full max-sm:[&>button]:flex-1 max-sm:[&>button]:px-2">
          <button type="button" onClick={act(startSession)} disabled={busy || on} className={solidButton}>
            <Play size={15} /> Start monitoring
          </button>
          <button type="button" onClick={act(stopSession)} disabled={busy || !on || st === "stopping"} className={quietButton}>
            <Square size={14} /> Stop monitoring
          </button>
        </div>
      </div>
      {note && (
        <p className="mt-3 rounded-md bg-ui-danger-bg px-3.5 py-2.5 text-xs leading-5 text-ui-danger-text" role="alert">
          {note}
          {link === "disconnected" && !note.includes("Reload") && " Reload the page to join live video again."}
        </p>
      )}

      <ShareCamera />

      {alerts.length > 0 && (
        <ul className="mt-4 space-y-1.5" aria-live="polite">
          {alerts.map((a) => (
            <li key={a} className="rounded-md border-l-2 border-ui-danger bg-ui-danger-bg px-3 py-2 text-xs text-ui-danger-text">{a}</li>
          ))}
        </ul>
      )}

      {tiles.length ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {tiles.map((t) => (
            <LiveTile key={t.identity} tile={t} boxes={boxesRef} status={statusRef} workerSeen={workerSeen} />
          ))}
        </div>
      ) : (
        <p className="mt-4 text-xs text-ui-muted">No phone or laptop camera is connected. Use “Share this device’s camera” on the device that should watch the area.</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- one camera, with boxes for the exact picture shown
function LiveTile({
  tile,
  boxes,
  status,
  workerSeen,
}: {
  tile: Tile;
  boxes: React.RefObject<Record<string, BoxFrame[]>>;
  status: React.RefObject<Record<string, CameraStatus>>;
  workerSeen: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cam = liveCamera(tile.camera);
  const s = status.current?.[tile.camera];
  const count = usePeopleNow().find((c) => c.camera === tile.camera);

  useEffect(() => {
    const v = video.current;
    const c = canvas.current;
    if (!v || !c) return;
    const { track } = tile;
    track.setPlayoutDelay(PLAYOUT_DELAY_S);
    track.attach(v);
    const clock = new FrameClock(track);
    let id = 0;
    let alive = true;
    const draw = (people: Person[] | null) => {
      const w = v.videoWidth;
      const h = v.videoHeight;
      if (!w) return;
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const g = c.getContext("2d");
      if (!g) return;
      g.clearRect(0, 0, w, h);
      g.lineWidth = Math.max(2, w / 400);
      const cs = status.current?.[tile.camera];
      for (const z of cs?.zones ?? []) {
        g.beginPath();
        z.points.forEach(([x, y], i) => (i ? g.lineTo(x * w, y * h) : g.moveTo(x * w, y * h)));
        g.closePath();
        g.fillStyle = "rgba(224,166,58,.14)";
        g.strokeStyle = "#e0a63a";
        g.fill();
        g.stroke();
      }
      g.font = `${Math.max(13, w / 55)}px system-ui`;
      for (const p of people ?? []) {
        g.strokeStyle = g.fillStyle = p[6] ? "#ff5a4f" : "#65d9e8";
        g.strokeRect(p[1] * w, p[2] * h, (p[3] - p[1]) * w, (p[4] - p[2]) * h);
        g.fillText(`#${p[0]}`, p[1] * w, Math.max(14, p[2] * h - 4));
      }
    };
    type Meta = { rtpTimestamp?: number };
    const rv = v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: Meta) => void) => number; cancelVideoFrameCallback?: (id: number) => void };
    const onFrame = (_now: number, meta: Meta) => {
      if (!alive) return;
      const list = boxes.current?.[tile.camera] ?? [];
      const ts = clock.capturedAt(meta.rtpTimestamp);
      draw(ts ? boxesFor(list, ts).people : (list[list.length - 1]?.p ?? null));
      id = rv.requestVideoFrameCallback?.(onFrame) ?? 0;
    };
    if (rv.requestVideoFrameCallback) id = rv.requestVideoFrameCallback(onFrame);
    const ended = () => draw(null);
    track.on(TrackEvent.Muted, ended);
    return () => {
      alive = false;
      if (id) rv.cancelVideoFrameCallback?.(id);
      track.off(TrackEvent.Muted, ended);
      track.detach(v);
    };
  }, [tile, boxes, status]);

  const monitored = workerSeen && s?.live && s.seconds_since_analysed < 3;
  const label = !monitored
    ? "Live video only · not monitored"
    : s?.zones_loaded === false
      ? "Monitoring · loading this camera’s zones"
      : s?.zones.length
        ? `Monitoring · ${s.analysed_fps} analysed/s`
        : "Monitoring · no zone saved for this camera, so no alerts";
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-ui-line bg-ui-page" data-camera={tile.camera}>
      <div className="relative bg-black">
        <video ref={video} playsInline autoPlay muted className="block aspect-video w-full object-contain" />
        <canvas ref={canvas} className="pointer-events-none absolute inset-0 size-full object-contain" />
      </div>
      <figcaption className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
        <span className="font-semibold">{cam?.name ?? tile.camera}</span>
        <span className={monitored ? "text-ui-ok" : "text-ui-muted"}>{label}</span>
        {monitored && count && (
          <span className="w-full tabular-nums text-ui-muted" data-testid="tile-count">
            {count.inView} in view
            {count.inZone !== null && <span className={count.inZone ? "font-semibold text-ui-danger-text" : ""}> · {count.inZone} inside the zone</span>}
          </span>
        )}
      </figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------- sending this device's camera
function ShareCamera() {
  const { getToken } = useAuth();
  const [camera, setCamera] = useState(LIVE_CAMERAS[0]?.id ?? "");
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [sharing, setSharing] = useState<{ room: Room; track: LocalVideoTrack } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const preview = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!sharing || !preview.current) return;
    const v = preview.current;
    sharing.track.attach(v);
    return () => {
      sharing.track.detach(v);
    };
  }, [sharing]);
  useEffect(
    () => () => {
      if (sharing) {
        sharing.track.stop();
        void sharing.room.disconnect();
      }
    },
    [sharing],
  );

  const stop = async () => {
    if (!sharing) return;
    // Turned off on purpose: tell the server, or it would alert the team that this camera went silent.
    await getToken().then((t) => cameraTurnedOff(t, camera)).catch(() => undefined);
    sharing.track.stop();
    await sharing.room.disconnect();
    setSharing(null);
    setMsg("");
  };

  const start = async () => {
    setBusy(true);
    setMsg("");
    let track: LocalVideoTrack | null = null;
    const room = newRoom();
    try {
      track = await createLocalVideoTrack({ facingMode: facing, resolution: { width: 1280, height: 720, frameRate: 30 } });
      const pass = await joinRoom(await getToken(), camera);
      room.on(RoomEvent.Reconnecting, () => setMsg("Connection dropped. Reconnecting… Keep this page open."));
      room.on(RoomEvent.Reconnected, () => setMsg("Sending. Keep this page open and the screen on."));
      room.on(RoomEvent.Disconnected, () => {
        setMsg("This camera was disconnected. Select Share to send it again.");
        setSharing(null);
      });
      await room.connect(pass.url, pass.token);
      await room.localParticipant.publishTrack(track, {
        source: Track.Source.Camera,
        videoCodec: "vp8",
        simulcast: true,
        videoEncoding: { maxBitrate: 1_700_000, maxFramerate: 30 },
        frameMetadata: { timestamp: true, frameId: true },
      });
      const offset = await serverOffset();
      await room.localParticipant.setAttributes({ offset: String(offset) }).catch(() => undefined);
      track.on(TrackEvent.Ended, () => setMsg("The device stopped the camera. Select Stop sharing, then share again."));
      try {
        await (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<unknown> } }).wakeLock?.request("screen");
      } catch {
        /* the phone may still lock itself */
      }
      setSharing({ room, track });
      setMsg("Sending. Keep this page open and the screen on.");
    } catch (e) {
      track?.stop();
      if (room.state !== ConnectionState.Disconnected) await room.disconnect();
      const name = e instanceof Error ? e.name : "";
      setMsg(
        e instanceof LiveControlError
          ? e.message
          : name === "NotAllowedError"
            ? "Camera permission was refused. Allow the camera for this site in the browser’s settings, then try again."
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "No camera was found on this device."
              : "The camera couldn’t be shared. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (!LIVE_CAMERAS.length) return null;
  return (
    <div className="mt-4 rounded-lg bg-ui-page p-3 sm:p-4">
      <h3 className="text-[13px] font-semibold">Share this device’s camera</h3>
      <div className="mt-2.5 flex flex-wrap items-end gap-2.5">
        <Select label="Send as" labelled onCard value={camera} onChange={setCamera} disabled={!!sharing} className="max-sm:w-full sm:w-[210px]">
          {LIVE_CAMERAS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.area})
            </option>
          ))}
        </Select>
        <Select label="Camera" labelled onCard value={facing} onChange={setFacing} disabled={!!sharing} className="max-sm:w-full sm:w-[210px]">
          <option value="user">Front or laptop camera</option>
          <option value="environment">Back camera (phone)</option>
        </Select>
        {sharing ? (
          <button type="button" onClick={() => void stop()} className={quietButton}>
            <CameraOff size={15} /> Stop sharing
          </button>
        ) : (
          <button type="button" onClick={() => void start()} disabled={busy || !camera} className={`${solidButton} max-sm:w-full`}>
            {busy ? <Loader size={15} className="animate-spin" /> : <Camera size={15} />} Share
          </button>
        )}
      </div>
      {msg && <p className="mt-2 text-xs text-ui-muted" role="status">{msg}</p>}
      {sharing && <video ref={preview} playsInline autoPlay muted className="mt-3 w-40 rounded-md bg-black" aria-label="What this device is sending" />}
    </div>
  );
}
