"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { type RemoteParticipant, type RemoteTrack, type RemoteVideoTrack, RoomEvent, Track, TrackEvent } from "livekit-client";
import { Camera, ChevronDown, MapPinned, Smartphone, Square } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import ConfirmDialog from "@/components/console/ConfirmDialog";
import Select from "@/components/Select";
import { quietButton, solidButton } from "@/components/StatePanel";
import { type CameraLabel, detectionFor, detectionLabel } from "@/lib/cameraState";
import {
  type BoxFrame,
  boxesFor,
  cameraOf,
  deviceId,
  FrameClock,
  getSession,
  insertBoxes,
  joinRoom,
  LIVE_CAMERAS,
  liveCamera,
  LiveControlError,
  type Person,
  type SessionState,
  startSession,
  stopCameras,
  stopSession,
} from "@/lib/liveControl";
import { setLiveMonitored, setPeopleNow, usePeopleNow } from "@/lib/liveStatus";
import { countPeople, type PeopleNow } from "@/lib/peopleCount";
import { CameraStation, type Facing, newRoom, useStation, WORKER } from "@/lib/station";
import { useNow } from "@/lib/time";
import { type ZoneLine, zoneLine } from "@/lib/zoneState";
import AddPhoneDialog from "./AddPhoneDialog";
import StatusChip, { type Tone } from "./StatusChip";
import { useSavedZones } from "./useSavedZones";
import { everyWhileVisible } from "@/lib/visibleTimer";

/** Pictures wait this long on screen so their own boxes arrive first (measured in the Phase 0 trial). */
const PLAYOUT_DELAY_S = 0.25;
const NO_PICTURE_MS = 5000;
const STOP_TIMEOUT_MS = 15_000;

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
  since: number;
}
type Session = SessionState & { startingSince?: number | null };

/** The device part of a camera identity (`<camera>.<who>-<device>`). */
const deviceOf = (identity: string) => identity.split(".", 2)[1]?.split("-").pop() ?? "";
const camName = (id: string) => liveCamera(id)?.name ?? id;

export default function LiveMonitoring() {
  const { state: auth, getToken } = useAuth();
  const signedIn = auth.status === "signed-in";
  const [station] = useState(() => new CameraStation(getToken)); // getToken is stable: it reads the current sign-in
  const mine = useStation(station);
  useEffect(() => () => station.dispose(), [station]);

  const [session, setSession] = useState<Session | null>(null);
  const [link, setLink] = useState<"connecting" | "connected" | "reconnecting" | "disconnected">("connecting");
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [paused, setPaused] = useState<Record<string, boolean>>({});
  const [stopping, setStopping] = useState<Record<string, number>>({});
  const [lastStatusAt, setLastStatusAt] = useState(0);
  const [analysed, setAnalysed] = useState(0);
  const [alerts, setAlerts] = useState<{ id: number; text: string }[]>([]);
  const alertSeq = useRef(0);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  /** The local-camera form, folded away while other cameras are on so it never crowds them. */
  const [localOpen, setLocalOpen] = useState(false);
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const [knownAtOpen, setKnownAtOpen] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{ kind: "one"; tile: Tile } | { kind: "all" } | null>(null);
  const [camera, setCamera] = useState(LIVE_CAMERAS[0]?.id ?? "");
  const [facing, setFacing] = useState<Facing>("user");
  const statusRef = useRef<Record<string, CameraStatus>>({}); // for drawing, every picture
  const [statuses, setStatuses] = useState<Record<string, CameraStatus>>({}); // for the words, about once a second
  const boxesRef = useRef<Record<string, BoxFrame[]>>({});
  const seenRef = useRef<Record<string, number>>({});
  const [seen, setSeen] = useState<Record<string, number>>({}); // when each tile last showed a new picture (to the second)
  const now = useNow();

  /** Called for every picture a tile shows; kept to one update a second. */
  const sawFrame = useCallback((identity: string) => {
    const t = Date.now();
    if (t - (seenRef.current[identity] ?? 0) < 1000) return;
    seenRef.current[identity] = t;
    setSeen((x) => ({ ...x, [identity]: t }));
  }, []);

  // ---------------------------------------------------------------- session state (detection starting, on, limits)
  const refresh = useCallback(async () => {
    try {
      const s = await getSession(await getToken());
      setSession((prev) => ({ ...s, startingSince: s.state === "starting" ? (prev?.startingSince ?? Date.now()) : null }));
    } catch (e) {
      setSession({ state: "failed", text: e instanceof LiveControlError ? e.message : "Live monitoring isn’t available right now." });
    }
  }, [getToken]);
  useEffect(() => {
    if (!signedIn) return;
    const first = setTimeout(() => void refresh(), 0);
    const stop = everyWhileVisible(() => void refresh(), 3000);
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [signedIn, refresh]);

  // ---------------------------------------------------------------- watching: every camera in this browser's room
  useEffect(() => {
    if (!signedIn) return;
    const room = newRoom(false);
    let closed = false;
    const add = (track: RemoteTrack, who: RemoteParticipant) => {
      const cam = cameraOf(who.identity);
      if (track.kind !== Track.Kind.Video || !cam) return;
      setTiles((ts) => [...ts.filter((t) => t.camera !== cam), { camera: cam, identity: who.identity, track: track as RemoteVideoTrack, since: Date.now() }]);
      setPaused((p) => ({ ...p, [who.identity]: who.attributes.paused === "1" }));
    };
    const gone = (identity: string) => {
      setTiles((ts) => ts.filter((t) => t.identity !== identity));
      setStopping((s) => {
        const next = { ...s };
        delete next[identity];
        return next;
      });
    };
    room.on(RoomEvent.TrackSubscribed, (track, _pub, who) => add(track, who));
    room.on(RoomEvent.TrackUnsubscribed, (_track, _pub, who) => gone(who.identity));
    room.on(RoomEvent.ParticipantDisconnected, (who) => gone(who.identity));
    room.on(RoomEvent.TrackMuted, (_pub, who) => setPaused((p) => ({ ...p, [who.identity]: true })));
    room.on(RoomEvent.TrackUnmuted, (_pub, who) => setPaused((p) => ({ ...p, [who.identity]: who.attributes.paused === "1" })));
    room.on(RoomEvent.ParticipantAttributesChanged, (_changed, who) => setPaused((p) => ({ ...p, [who.identity]: who.attributes.paused === "1" })));
    room.on(RoomEvent.Reconnecting, () => setLink("reconnecting"));
    room.on(RoomEvent.Reconnected, () => setLink("connected"));
    room.on(RoomEvent.Disconnected, () => !closed && setLink("disconnected"));
    room.on(RoomEvent.DataReceived, (payload, who, _kind, topic) => {
      if (who?.identity !== WORKER) return; // only the detector may send boxes, alerts and status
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
        setStatuses(statusRef.current);
        setLastStatusAt(Date.now());
        setAnalysed(Object.values(statusRef.current).filter((c) => c.live && c.seconds_since_analysed < 3).length);
      } else if (topic === "alert") {
        const e = m.event as { camera_id: string; event_type?: string; weapon_class?: string };
        const at = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        const line = e.event_type === "weapon_detected"
          ? `${at} · Possible ${e.weapon_class === "gun" ? "gun" : e.weapon_class === "knife" ? "knife" : "weapon"} on ${camName(e.camera_id)}. Check the snapshot in incidents.`
          : `${at} · ${m.joined ? `Another entry on ${camName(e.camera_id)}. Added to the open incident.` : `Restricted zone entry on ${camName(e.camera_id)}. Saved to incidents.`}`;
        const id = ++alertSeq.current;
        setAlerts((a) => [{ id, text: line }, ...a].slice(0, 5));
      }
    });
    (async () => {
      // A dropped link retries on its own, a few times, before asking for a reload.
      for (let attempt = 0; attempt < 4 && !closed; attempt++) {
        try {
          const pass = await joinRoom(await getToken());
          if (closed) return;
          await room.connect(pass.url, pass.token);
          setLink("connected");
          for (const p of room.remoteParticipants.values()) for (const pub of p.videoTrackPublications.values()) if (pub.track) add(pub.track, p);
          return;
        } catch (e) {
          if (attempt === 3) {
            setLink("disconnected");
            setNote(e instanceof LiveControlError ? e.message : "Live video couldn’t connect. Reload the page to try again.");
          } else await new Promise((r) => setTimeout(r, 3000));
        }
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
  useEffect(() => {
    const counts: PeopleNow[] = [];
    if (signedIn && workerSeen)
      for (const [cam, s] of Object.entries(statusRef.current)) {
        const n = s.live && s.seconds_since_analysed < 3 ? countPeople(boxesRef.current[cam] ?? []) : null;
        if (n) counts.push({ camera: cam, inView: n.inView, inZone: s.zones_loaded !== false && s.zones.length ? n.inZone : null });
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

  const savedZones = useSavedZones(tiles.map((t) => t.camera));
  if (!signedIn) return null;

  const own = deviceId();
  const analysingCam = (cam: string) => {
    const s = statuses[cam];
    return workerSeen && !!s?.live && s.seconds_since_analysed < 3;
  };
  // Pictures are arriving if this page decoded one lately, or the detector analysed this camera just now.
  const fresh = (t: Tile) => analysingCam(t.camera) || (now ?? 0) - Math.max(seen[t.identity] ?? 0, t.since) < NO_PICTURE_MS;
  const labelFor = (t: Tile): CameraLabel => {
    const asked = stopping[t.identity];
    if (asked)
      return now !== null && now - asked > STOP_TIMEOUT_MS
        ? { tone: "warn", text: "That device didn’t respond", detail: "It may be offline. Its camera stops when its page closes.", attention: true }
        : { tone: "busy", text: "Stopping…", detail: "", attention: false };
    // Pictures still arriving win: a desktop browser keeps sending from a hidden tab. Phones pause the camera instead.
    if (!fresh(t))
      return paused[t.identity]
        ? { tone: "warn", text: "Paused · camera screen is off", detail: "It resumes when that device’s screen is on with the page open.", attention: true }
        : { tone: "warn", text: "No picture right now", detail: "Check the camera device and its internet.", attention: true };
    return detectionLabel(detectionFor(session?.state, analysingCam(t.camera)), session?.startingSince ?? null, now);
  };
  const labels = tiles.map(labelFor);
  const zoneLines: ZoneLine[] = tiles.map((t, i) =>
    zoneLine(
      savedZones[t.camera],
      labels[i].text === "Detecting people" && statuses[t.camera]?.zones_loaded !== false ? (statuses[t.camera]?.zones ?? []).map((z) => z.id) : null,
      aspects[t.identity] ?? null,
    ),
  );
  const zonesOn = zoneLines.filter((z) => z.on).length;
  const attention = labels.filter((l) => l.attention).length;
  const detecting = labels.filter((l) => l.text === "Detecting people").length;
  const summary: { tone: Tone; text: string } = !tiles.length
    ? station.busy
      ? { tone: "busy", text: "Starting a camera…" }
      : { tone: "off", text: "Not monitoring" }
    : labels.some((l) => l.text === "Stopping…")
      ? { tone: "busy", text: "Stopping…" }
      : attention
      ? { tone: "warn", text: `${attention} camera${attention === 1 ? " needs" : "s need"} attention` }
      : detecting === tiles.length
        ? { tone: "ok", text: `Detecting people · ${detecting} camera${detecting === 1 ? "" : "s"}` }
        : { tone: "busy", text: "Starting detection…" };
  const detectionOff = ["off", "failed", "busy", "limit"].includes(session?.state ?? "off");
  const arrived = addOpen ? (tiles.find((t) => !knownAtOpen.includes(t.identity) && deviceOf(t.identity) !== own)?.camera ?? null) : null;

  const resume = async () => {
    setBusy(true);
    setNote("");
    try {
      // Only when a camera is really delivering pictures here; a button press alone never starts detection.
      if (!tiles.some(fresh)) {
        setNote("No camera is sending video, so detection wasn’t started.");
        return;
      }
      setSession(await startSession(await getToken()));
    } catch (e) {
      setNote(e instanceof LiveControlError ? e.message : "Detection couldn’t be started. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const stopOne = async (t: Tile) => {
    setConfirm(null);
    if (deviceOf(t.identity) === own && station.on) return void station.stop();
    setStopping((s) => ({ ...s, [t.identity]: Date.now() }));
    try {
      const token = await getToken();
      await stopCameras(token, t.camera);
      if (tiles.length === 1) await stopSession(token); // that was the last camera: detection stops now, not in 2 minutes
    } catch (e) {
      setNote(e instanceof LiveControlError ? e.message : "That camera couldn’t be stopped. Try again.");
    }
  };

  const stopAll = async () => {
    setConfirm(null);
    setStopping(Object.fromEntries(tiles.filter((t) => deviceOf(t.identity) !== own).map((t) => [t.identity, Date.now()])));
    try {
      setSession(await stopCameras(await getToken()));
    } catch (e) {
      setNote(e instanceof LiveControlError ? e.message : "The cameras couldn’t be stopped. Try again.");
    }
    if (station.on) await station.stop();
  };

  const startMine = () => void station.start(camera, facing);
  const remoteCount = tiles.filter((t) => deviceOf(t.identity) !== own).length;

  return (
    <section className="min-w-0 rounded-[10px] border border-ui-line bg-ui-panel p-4 sm:p-5" aria-labelledby="cameras-heading">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 id="cameras-heading" className="text-[17px] font-semibold leading-[21px]">
            Cameras
          </h2>
          <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1" role="status">
            <span data-testid="live-summary">
              <StatusChip tone={summary.tone}>{summary.text}</StatusChip>
            </span>
            {tiles.length > 0 && (
              <span data-testid="zone-summary">
                <StatusChip tone={zonesOn === tiles.length ? "ok" : "warn"}>
                  {zonesOn === 0 ? "No zone alerts" : `Zone alerts on ${zonesOn} of ${tiles.length} camera${tiles.length === 1 ? "" : "s"}`}
                </StatusChip>
              </span>
            )}
          </p>
          {link !== "connected" && link !== "connecting" && (
            <p className="mt-1.5 text-xs text-ui-warn" role="status">
              {link === "reconnecting" ? "Connection to live video dropped. Reconnecting…" : "Live video disconnected. Reload the page to join again."}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2.5 max-sm:w-full max-sm:[&>button]:flex-1">
          <button
            type="button"
            onClick={() => {
              setKnownAtOpen(tiles.map((t) => t.identity));
              setAddOpen(true);
            }}
            className={quietButton}
          >
            <Smartphone size={15} /> Add a phone
          </button>
          {tiles.length > 0 && (
            <button type="button" onClick={() => setConfirm({ kind: "all" })} className={quietButton}>
              <Square size={14} /> Stop all cameras
            </button>
          )}
        </div>
      </div>

      {tiles.length > 0 && detectionOff && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-md bg-ui-page px-3.5 py-2.5 text-xs">
          <span className="text-ui-muted">
            {session?.state === "busy"
              ? "Detection is in use by another browser right now. Your video still shows."
              : session?.state === "limit"
                ? "Detection time for today is used up. Video still shows."
                : session?.state === "failed"
                  ? "Detection didn’t start."
                  : "Video is live, but detection is off."}
          </span>
          {session?.state !== "limit" && (
            <button type="button" onClick={() => void resume()} disabled={busy} className={quietButton}>
              {session?.state === "off" ? "Resume detection" : "Try again"}
            </button>
          )}
        </div>
      )}
      {note && (
        <p className="mt-3 rounded-md bg-ui-danger-bg px-3.5 py-2.5 text-xs leading-5 text-ui-danger-text" role="alert">
          {note}
        </p>
      )}

      {alerts.length > 0 && (
        <ul className="mt-4 space-y-1.5" aria-live="polite">
          {alerts.map((a) => (
            <li key={a.id} className="rounded-md border-l-2 border-ui-danger bg-ui-danger-bg px-3 py-2 text-xs text-ui-danger-text">
              {a.text}{" "}
              <Link href="/incidents" className="underline">
                Open incidents
              </Link>
            </li>
          ))}
        </ul>
      )}

      {tiles.length ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {tiles.map((t, i) => (
            <LiveTile
              key={t.identity}
              tile={t}
              label={labels[i]}
              ownDevice={deviceOf(t.identity) === own}
              boxes={boxesRef}
              status={statusRef}
              showBoxes={labels[i].text === "Detecting people"}
              zone={zoneLines[i]}
              onAspect={(a) => setAspects((x) => (x[t.identity] === a ? x : { ...x, [t.identity]: a }))}
              onFrame={() => sawFrame(t.identity)}
              onStop={() => setConfirm({ kind: "one", tile: t })}
            />
          ))}
        </div>
      ) : (
        <p className="mt-4 text-xs leading-5 text-ui-muted">
          No camera is on. Start this device’s camera, or select Add a phone to use a phone as a camera.
          <span className="sm:hidden">
            {" "}
            On a phone used only as a camera, open the{" "}
            <Link href="/camera" className="underline">
              camera screen
            </Link>
            .
          </span>
        </p>
      )}

      {/* This device's own camera */}
      {tiles.length > 0 && !station.on && !station.busy && !localOpen ? (
        <button type="button" onClick={() => setLocalOpen(true)} className={`${quietButton} mt-4 h-9 text-xs`} data-testid="open-local-camera">
          <Camera size={14} /> Also use this device’s camera <ChevronDown size={14} />
        </button>
      ) : (
      <div className="mt-4 rounded-lg bg-ui-page p-3 sm:p-4" data-testid="local-camera">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[13px] font-semibold">This device’s camera{tiles.length > 0 && !station.on ? <span className="font-normal text-ui-muted"> · optional</span> : null}</h3>
          {tiles.length > 0 && !station.on && !station.busy && (
            <button type="button" onClick={() => setLocalOpen(false)} className="text-xs text-ui-muted underline">
              Hide
            </button>
          )}
        </div>
        {station.on ? (
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
            <span>
              Sending as <strong>{camName(mine.camera)}</strong>.
            </span>
            {mine.phase !== "live" && <StatusChip tone="warn">{mine.message || "Paused"}</StatusChip>}
            <button type="button" onClick={() => void station.stop()} className={quietButton}>
              <Square size={14} /> Stop this device’s camera
            </button>
          </div>
        ) : (
          <>
            <div className="mt-2.5 flex flex-wrap items-end gap-2.5">
              <Select label="Camera name" labelled onCard value={camera} onChange={setCamera} disabled={station.busy} className="max-sm:w-full sm:w-[210px]">
                {LIVE_CAMERAS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.area})
                  </option>
                ))}
              </Select>
              <Select label="Lens" labelled onCard value={facing} onChange={setFacing} disabled={station.busy} className="max-sm:w-full sm:w-[170px]">
                <option value="user">Front camera</option>
                <option value="environment">Back camera</option>
              </Select>
              <button type="button" onClick={startMine} disabled={station.busy || !camera} className={`${solidButton} max-sm:w-full`} data-testid="start-this-camera">
                <Camera size={15} /> Start monitoring
              </button>
            </div>
            {mine.phase === "error" && mine.message ? (
              <p className="mt-2.5 rounded-md bg-ui-warn-bg px-3 py-2 text-xs leading-5 text-ui-warn" role="alert" data-testid="local-camera-error">
                <strong>This device’s camera didn’t start.</strong> {mine.message}
                {tiles.length > 0 && " Your other cameras aren’t affected."}
              </p>
            ) : (
              <p className="mt-2 text-xs text-ui-muted" role="status">
                {mine.message || "Detection starts once this camera’s video is arriving, and runs only while a camera is on."}
              </p>
            )}
          </>
        )}
      </div>
      )}

      <AddPhoneDialog open={addOpen} onClose={() => setAddOpen(false)} arrived={arrived ? camName(arrived) : null} />
      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm?.kind === "all"
            ? "Stop all cameras?"
            : confirm && deviceOf(confirm.tile.identity) === own
              ? `Stop ${camName(confirm.tile.camera)} on this device?`
              : confirm?.kind === "one"
                ? `Stop ${camName(confirm.tile.camera)} on the other device?`
                : "Stop camera?"
        }
        body={
          confirm?.kind === "all"
            ? `Every camera stops sending video and detection stops${remoteCount ? `, including ${remoteCount === 1 ? "the camera on a linked phone" : `${remoteCount} cameras on linked phones`}. Those phones will show “Monitoring was stopped from the dashboard.”` : "."}`
            : confirm && deviceOf(confirm.tile.identity) === own
              ? "This device’s camera stops sending video, and detection for it stops."
              : "The phone or other device stops sending this camera’s video, and detection for it stops. That device will show “Monitoring was stopped from the dashboard.”"
        }
        confirm={confirm?.kind === "all" ? "Stop all cameras" : confirm && deviceOf(confirm.tile.identity) !== own ? "Stop that device’s camera" : "Stop camera"}
        cancel="Keep monitoring"
        onConfirm={() => void (confirm?.kind === "all" ? stopAll() : confirm && stopOne(confirm.tile))}
        onCancel={() => setConfirm(null)}
      />
    </section>
  );
}

// ---------------------------------------------------------------- one camera, with boxes for the exact picture shown
function LiveTile({
  tile,
  label,
  ownDevice,
  boxes,
  status,
  showBoxes,
  zone,
  onAspect,
  onFrame,
  onStop,
}: {
  tile: Tile;
  label: CameraLabel;
  ownDevice: boolean;
  boxes: React.RefObject<Record<string, BoxFrame[]>>;
  status: React.RefObject<Record<string, CameraStatus>>;
  showBoxes: boolean;
  zone: ZoneLine;
  onAspect: (aspect: number) => void;
  onFrame: () => void;
  onStop: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const count = usePeopleNow().find((c) => c.camera === tile.camera);
  const showRef = useRef(showBoxes);
  const frameRef = useRef(onFrame);
  const aspectRef = useRef(onAspect);
  useEffect(() => {
    showRef.current = showBoxes;
    frameRef.current = onFrame;
    aspectRef.current = onAspect;
  });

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
      if (!showRef.current) return;
      g.lineWidth = Math.max(2, w / 400);
      for (const z of status.current?.[tile.camera]?.zones ?? []) {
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
    const onVideoFrame = (_now: number, meta: Meta) => {
      if (!alive) return;
      frameRef.current();
      const list = boxes.current?.[tile.camera] ?? [];
      const ts = clock.capturedAt(meta.rtpTimestamp);
      draw(ts ? boxesFor(list, ts).people : (list[list.length - 1]?.p ?? null));
      id = rv.requestVideoFrameCallback?.(onVideoFrame) ?? 0;
    };
    if (rv.requestVideoFrameCallback) id = rv.requestVideoFrameCallback(onVideoFrame);
    // Frame callbacks stop for a video that is not on screen; the decoded-frame count does not.
    let decoded = 0;
    const poll = window.setInterval(() => {
      const n = v.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
      if (n > decoded) frameRef.current();
      decoded = n;
    }, 1000);
    const ended = () => draw(null);
    const sized = () => v.videoWidth && v.videoHeight && aspectRef.current(Math.round((v.videoWidth / v.videoHeight) * 100) / 100);
    v.addEventListener("resize", sized);
    track.on(TrackEvent.Muted, ended);
    return () => {
      alive = false;
      if (id) rv.cancelVideoFrameCallback?.(id);
      clearInterval(poll);
      v.removeEventListener("resize", sized);
      track.off(TrackEvent.Muted, ended);
      track.detach(v);
    };
  }, [tile, boxes, status]);

  const cam = liveCamera(tile.camera);
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-ui-line bg-ui-page" data-camera={tile.camera}>
      <div className="relative bg-black">
        <video ref={video} playsInline autoPlay muted className="block aspect-video w-full object-contain" aria-label={`${cam?.name ?? tile.camera} live video`} />
        <canvas ref={canvas} className="pointer-events-none absolute inset-0 size-full object-contain" aria-hidden />
      </div>
      <figcaption className="px-3 py-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold">
            {cam?.name ?? tile.camera}
            <span className="ml-1.5 font-normal text-ui-muted">{ownDevice ? "· this device" : "· linked device"}</span>
          </span>
          <StatusChip tone={label.tone} testId="tile-state">
            {label.text}
          </StatusChip>
        </div>
        {label.detail && <p className="mt-1 text-ui-muted">{label.detail}</p>}
        {showBoxes && count && (
          <p className="mt-1 tabular-nums text-ui-muted" data-testid="tile-count">
            {count.inView} in view
            {count.inZone !== null && <span className={count.inZone ? "font-semibold text-ui-danger-text" : ""}> · {count.inZone} inside the zone</span>}
          </p>
        )}
        <div className="mt-2 rounded-md bg-ui-panel px-2.5 py-2" data-testid="tile-zone">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusChip tone={zone.tone}>{zone.text}</StatusChip>
            {zone.action && (
              <Link href={zone.action === "Open zones" ? "/zones" : `/zones?camera=${encodeURIComponent(tile.camera)}`} className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 font-medium text-ui-accent hover:bg-ui-control" data-testid="tile-zone-link">
                <MapPinned size={14} /> {zone.action}
              </Link>
            )}
          </div>
          {zone.detail && <p className="mt-1 text-ui-muted">{zone.detail}</p>}
        </div>
        <button type="button" onClick={onStop} className={`${quietButton} mt-2 h-9 text-xs`}>
          <Square size={12} /> {ownDevice ? "Stop this camera" : "Stop this camera on its device"}
        </button>
      </figcaption>
    </figure>
  );
}
