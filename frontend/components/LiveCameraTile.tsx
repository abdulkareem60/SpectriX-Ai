"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader, LogIn, Radio } from "lucide-react";
import { useAuth } from "./AuthProvider";
import CameraPreviewCard from "./CameraPreviewCard";
import { ApiError, fetchLiveVideo } from "@/lib/api";
import { type ActiveZone, type DetectionFrame, type LiveStream, measureLog, nowMs, pushBounded } from "@/lib/live";
import { DEFAULT_OVERLAY, boxesAt, insertDetections, type TimedDetections } from "@/lib/overlay";

/**
 * Live camera tile: the camera's video over WebRTC (WHEP) straight from the relay, with the worker's person
 * boxes drawn on top.
 *
 * - The video never waits for detection: it plays at the camera's frame rate even when detection is slow.
 * - Boxes are matched to video frames by time. Each analysed frame carries the time the worker received it; each
 *   video frame has the time the browser received it (requestVideoFrameCallback `receiveTime`). Both read the
 *   same relay, so equal times mean the same picture (the offset was measured, see docs/live-video.md).
 * - "Boxes aligned" (default) shows the video slightly later (WebRTC jitter buffer) so the detections for each
 *   picture have arrived and boxes are blended between two real detections. "Lowest delay" shows the video as
 *   soon as possible and moves boxes on along their last velocity for at most 0.4 s.
 * - Boxes older than that are hidden, never left on screen. Alerts never come from these boxes.
 *
 * Note: matching by time assumes the worker and this browser share a clock (same computer, or both synced).
 */

type Mode = "aligned" | "lowest-delay";
type Phase =
  | { kind: "loading" }
  | { kind: "no-live" }
  | { kind: "unreachable" } // configured, but this browser cannot reach the relay: show the preview instead
  | { kind: "connecting"; attempt: number }
  | { kind: "playing" }
  | { kind: "error"; message: string };

const KEEP_DETECTIONS_MS = 6000;
const ZONE_VISIBLE_MS = 10_000; // zones are drawn only while the worker reports them, so a stopped worker never looks active
const FREEZE_RECONNECT_MS = 4000;
const ALIGN_MARGIN_MS = 120;
const MAX_ALIGN_DELAY_MS = 2500;
const MAX_FIRST_ATTEMPTS = 3; // a relay never reached after this many tries: fall back to the camera preview
// Measured offset between the worker's and the browser's receive times for the same frame (see docs/live-video.md).
const DEFAULT_OFFSET_MS = 40; // measured 2026-12-12 with a frame-numbered clip: the worker gets a frame ~40 ms after the browser

interface VideoFrameMeta {
  receiveTime?: number;
  presentationTime: number;
  expectedDisplayTime: number;
  rtpTimestamp?: number;
  mediaTime: number;
  presentedFrames: number;
}

type RVFCVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: VideoFrameMeta) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

function percentile(values: number[], p: number): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

async function waitForIce(pc: RTCPeerConnection, ms: number) {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(t);
        resolve();
      }
    });
  });
}

/** WHEP (WebRTC-HTTP Egress Protocol): one POST with our offer, the relay answers. Returns a close function. */
async function connectWhep(url: string, video: HTMLVideoElement, onPc: (pc: RTCPeerConnection) => void): Promise<() => void> {
  const pc = new RTCPeerConnection();
  onPc(pc);
  pc.addTransceiver("video", { direction: "recvonly" });
  pc.ontrack = (ev) => {
    video.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
  };
  await pc.setLocalDescription(await pc.createOffer());
  await waitForIce(pc, 1500);
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/sdp" }, body: pc.localDescription!.sdp });
  if (res.status !== 201) {
    pc.close();
    throw new Error(res.status === 404 ? "The relay has no stream for this camera (is the phone streaming?)" : `The relay answered HTTP ${res.status}`);
  }
  const location = res.headers.get("Location");
  await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
  return () => {
    pc.close();
    if (location) void fetch(new URL(location, url), { method: "DELETE" }).catch(() => undefined);
  };
}

export default function LiveCameraTile({ cameraId, live }: { cameraId: string; live: LiveStream | null }) {
  const { state: auth, getToken } = useAuth();
  const signedIn = auth.status === "signed-in";
  const videoRef = useRef<RVFCVideo | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const detectionsRef = useRef<TimedDetections[]>([]);
  const zonesRef = useRef<{ zones: ActiveZone[]; at: number }>({ zones: [], at: 0 });
  const detectionDelayRef = useRef<number[]>([]); // ms from worker receive to arrival here, recent frames
  const lastFrameAtRef = useRef(0);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [liveUrl, setLiveUrl] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("aligned");
  const [stats, setStats] = useState({ fps: 0, boxRate: 0, delayMs: NaN, overlay: "none" as string });
  const [reconnectKey, setReconnectKey] = useState(0);

  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const offsetMs = Number(params?.get("overlayOffsetMs") ?? DEFAULT_OFFSET_MS) || 0;

  // 1. Is live video configured for this camera?
  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetchLiveVideo(await getToken(), cameraId, controller.signal);
        if (res) setLiveUrl(res.url);
        else setPhase({ kind: "no-live" });
      } catch (err) {
        if (controller.signal.aborted) return;
        setPhase({ kind: "error", message: err instanceof ApiError ? err.message : "Could not load the live video settings." });
      }
    })();
    return () => controller.abort();
  }, [signedIn, getToken, cameraId]);

  // 2. Detections from the live stream (newest few seconds).
  useEffect(() => {
    if (!live) return;
    const log = measureLog();
    return live.onDetections((d: DetectionFrame, receivedAt) => {
      if (d.camera_id !== cameraId) return;
      const t = Date.parse(d.captured_at);
      if (!Number.isFinite(t)) return;
      const list = detectionsRef.current;
      insertDetections(list, { t, people: d.people });
      const newest = list[list.length - 1].t;
      while (list[0].t < newest - KEEP_DETECTIONS_MS) list.shift();
      if (t === newest) zonesRef.current = { zones: d.zones ?? [], at: receivedAt };
      const delays = detectionDelayRef.current;
      delays.push(receivedAt - t);
      if (delays.length > 50) delays.shift();
      if (log) pushBounded(log.detections, { captured: t, analysed: Date.parse(d.analysed_at), server: Date.parse(d.server_time), received: receivedAt, people: d.people.length, frame_index: d.frame_index });
    });
  }, [live, cameraId]);

  // 3. WebRTC playback, with reconnect.
  useEffect(() => {
    if (!liveUrl || !videoRef.current) return;
    const video = videoRef.current;
    let close: (() => void) | null = null;
    let stopped = false;
    let attempt = 0;
    let everConnected = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = async () => {
      if (stopped) return;
      setPhase({ kind: "connecting", attempt });
      try {
        close = await connectWhep(liveUrl, video, (pc) => {
          pcRef.current = pc;
          pc.addEventListener("connectionstatechange", () => {
            if (stopped) return;
            if (pc.connectionState === "connected") {
              attempt = 0;
              everConnected = true;
              setPhase({ kind: "playing" });
            } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
              scheduleRetry();
            }
          });
        });
        lastFrameAtRef.current = performance.now();
      } catch (err) {
        if (!stopped) {
          setPhase({ kind: "error", message: err instanceof Error ? err.message : "Could not start the live video." });
          scheduleRetry();
        }
      }
    };
    const scheduleRetry = () => {
      if (stopped || retryTimer) return;
      close?.();
      close = null;
      attempt += 1;
      if (!everConnected && attempt >= MAX_FIRST_ATTEMPTS) {
        stopped = true;
        setPhase({ kind: "unreachable" });
        return;
      }
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        void connect();
      }, Math.min(10_000, 1000 * attempt));
    };
    void connect();
    // Frozen picture with an open connection: reconnect.
    const watchdog = setInterval(() => {
      if (!stopped && close && performance.now() - lastFrameAtRef.current > FREEZE_RECONNECT_MS) scheduleRetry();
    }, 1000);
    return () => {
      stopped = true;
      clearInterval(watchdog);
      clearTimeout(retryTimer);
      close?.();
      pcRef.current = null;
      video.srcObject = null;
    };
  }, [liveUrl, reconnectKey]);

  // 4. "Boxes aligned": hold the video back just long enough for its detections to arrive.
  useEffect(() => {
    const apply = () => {
      const receiver = pcRef.current?.getReceivers().find((r) => r.track?.kind === "video") as
        | (RTCRtpReceiver & { jitterBufferTarget?: number | null })
        | undefined;
      if (!receiver || !("jitterBufferTarget" in receiver)) return;
      const p90 = percentile(detectionDelayRef.current, 90);
      receiver.jitterBufferTarget =
        mode === "aligned" && Number.isFinite(p90) ? Math.min(MAX_ALIGN_DELAY_MS, Math.max(0, p90 + ALIGN_MARGIN_MS - offsetMs)) : null;
    };
    apply();
    const t = setInterval(apply, 2000);
    return () => clearInterval(t);
  }, [mode, offsetMs, phase.kind]);

  // 5. Draw boxes for every video frame shown.
  const draw = useCallback(
    (meta: VideoFrameMeta) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas) return { state: "none", boxes: 0, ageMs: NaN };
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return { state: "none", boxes: 0, ageMs: NaN };
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // The browser's receive time for this picture, on the wall clock.
      const frameTime = performance.timeOrigin + (meta.receiveTime ?? meta.presentationTime) + offsetMs;
      const { boxes, state, ageMs } = boxesAt(detectionsRef.current, frameTime, DEFAULT_OVERLAY);
      // Picture area inside the element (object-contain letterboxing).
      const vw = video.videoWidth || 4;
      const vh = video.videoHeight || 3;
      const scale = Math.min(w / vw, h / vh);
      const ox = (w - vw * scale) / 2;
      const oy = (h - vh * scale) / 2;
      const { zones, at } = zonesRef.current;
      if (nowMs() - at < ZONE_VISIBLE_MS) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#ef4444";
        ctx.font = "bold 11px ui-sans-serif, system-ui";
        ctx.setLineDash([6, 4]);
        for (const z of zones) {
          const pts = z.points.map(([x, y]) => [ox + x * vw * scale, oy + y * vh * scale] as const);
          ctx.beginPath();
          pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.closePath();
          ctx.fillStyle = "rgba(239, 68, 68, 0.12)";
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#fca5a5";
          ctx.fillText(z.name || z.id, Math.min(...pts.map((p) => p[0])) + 6, Math.min(...pts.map((p) => p[1])) + 16);
        }
        ctx.setLineDash([]);
      }
      ctx.lineWidth = 2;
      ctx.font = "11px ui-sans-serif, system-ui";
      for (const b of boxes) {
        const [x1, y1, x2, y2] = b.box;
        const color = b.in_zone ? "#ef4444" : "#22c55e";
        ctx.strokeStyle = color;
        ctx.globalAlpha = state === "predicted" ? 0.8 : 1;
        ctx.strokeRect(ox + x1 * vw * scale, oy + y1 * vh * scale, (x2 - x1) * vw * scale, (y2 - y1) * vh * scale);
        ctx.fillStyle = color;
        ctx.fillText(`#${b.track_id}`, ox + x1 * vw * scale + 2, Math.max(10, oy + y1 * vh * scale - 3));
      }
      ctx.globalAlpha = 1;
      return { state, boxes: boxes.length, ageMs };
    },
    [offsetMs],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video?.requestVideoFrameCallback || phase.kind !== "playing") return;
    const log = measureLog();
    let handle = 0;
    let frames = 0;
    let windowStart = performance.now();
    let lastState = "none";
    const onFrame = (_now: number, meta: VideoFrameMeta) => {
      lastFrameAtRef.current = performance.now();
      frames += 1;
      const r = draw(meta);
      lastState = r.state;
      if (log) {
        pushBounded(log.frames, {
          receive: performance.timeOrigin + (meta.receiveTime ?? NaN),
          presented: performance.timeOrigin + meta.presentationTime,
          expected: performance.timeOrigin + meta.expectedDisplayTime,
          rtp: meta.rtpTimestamp,
          mediaTime: meta.mediaTime,
          presentedFrames: meta.presentedFrames,
        });
        pushBounded(log.draws, { t: nowMs(), state: r.state, boxes: r.boxes, ageMs: r.ageMs });
      }
      const elapsed = performance.now() - windowStart;
      if (elapsed >= 1000) {
        const det = detectionsRef.current;
        const recent = det.filter((d) => d.t > nowMs() - 3000).length / 3;
        setStats({ fps: (frames * 1000) / elapsed, boxRate: recent, delayMs: percentile(detectionDelayRef.current, 50), overlay: lastState });
        frames = 0;
        windowStart = performance.now();
      }
      handle = video.requestVideoFrameCallback!(onFrame);
    };
    handle = video.requestVideoFrameCallback(onFrame);
    return () => video.cancelVideoFrameCallback?.(handle);
  }, [phase.kind, draw]);

  if (!signedIn) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-6 flex flex-col items-center gap-2 text-sm text-slate-500">
        <LogIn size={20} /> Sign in to see the live camera.
      </div>
    );
  }
  if (phase.kind === "no-live") return <CameraPreviewCard cameraId={cameraId} />;
  if (phase.kind === "unreachable") {
    return (
      <div className="space-y-1" data-testid="live-unreachable">
        <CameraPreviewCard cameraId={cameraId} />
        <p className="px-1 text-[11px] text-slate-500 dark:text-slate-400">
          Live video is not reachable from this device, so this is the camera preview.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setPhase({ kind: "connecting", attempt: 0 });
              setReconnectKey((k) => k + 1);
            }}
          >
            Try live video
          </button>
        </p>
      </div>
    );
  }

  const overlayNote =
    stats.overlay === "stale" ? "Boxes hidden: detection is behind" : stats.overlay === "predicted" ? "Boxes estimated between detections" : null;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 overflow-hidden" data-testid="live-camera-tile">
      <div className="relative aspect-[4/3] bg-black">
        <video ref={videoRef} className="absolute inset-0 w-full h-full object-contain" autoPlay muted playsInline data-testid="live-video" />
        <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" data-testid="live-overlay" />
        {phase.kind !== "playing" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-slate-300 bg-black/60 p-4 text-center">
            {phase.kind === "error" ? <AlertCircle size={20} className="text-amber-400" /> : <Loader size={20} className="animate-spin" />}
            {phase.kind === "error" ? phase.message : phase.kind === "connecting" && phase.attempt ? "Reconnecting to the live video…" : "Connecting to the live video…"}
          </div>
        )}
        {phase.kind === "playing" && overlayNote && (
          <span className="absolute left-2 bottom-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-slate-200">{overlayNote}</span>
        )}
      </div>
      <div className="px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1">
          <Radio size={12} className={phase.kind === "playing" ? "text-red-500" : "text-slate-400"} /> {cameraId}
        </span>
        <span data-testid="live-fps">{phase.kind === "playing" ? `${stats.fps.toFixed(0)} fps` : "—"}</span>
        <span data-testid="live-box-rate">boxes {stats.boxRate.toFixed(1)}/s</span>
        <span>detections {Number.isFinite(stats.delayMs) ? `${(stats.delayMs / 1000).toFixed(2)} s behind` : "not arriving"}</span>
        <label className="ml-auto flex items-center gap-1">
          <span className="sr-only">Video mode</span>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
            className="rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1 py-0.5 text-[11px]"
            data-testid="live-mode"
          >
            <option value="aligned">Boxes aligned</option>
            <option value="lowest-delay">Lowest delay</option>
          </select>
        </label>
        {phase.kind === "error" && (
          <button type="button" className="underline" onClick={() => setReconnectKey((k) => k + 1)}>
            Retry
          </button>
        )}
      </div>
    </div>
  );
}
