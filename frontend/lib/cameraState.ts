// The one state a camera shows, in the same words on the dashboard and on the phone. Built from what is already known:
// the session state from the API, the GPU worker's per-camera report, and whether pictures are arriving.

import type { Tone } from "@/components/live/StatusChip";
import type { LiveState } from "./liveControl";

/** What detection is doing for this camera. */
export type Detection = "off" | "starting" | "connecting" | "on" | "busy" | "limit" | "failed" | "silent" | "stopping";

/** The local time when the daily detection allowance resets (00:00 UTC). */
export function limitResetTime(now = Date.now()): string {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return new Date(next).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** "0:42" */
export function elapsed(since: number | null, now: number | null): string {
  if (!since || !now) return "";
  const s = Math.max(0, Math.round((now - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export interface CameraLabel {
  tone: Tone;
  text: string;
  /** A longer explanation under the chip, or "". */
  detail: string;
  /** Counts as needing attention in the dashboard's summary. */
  attention: boolean;
}

/** Detection for one camera, from the session state and whether the worker analysed this camera in the last seconds. */
export function detectionFor(state: LiveState | undefined, analysing: boolean): Detection {
  switch (state) {
    case "monitoring":
    case "waiting":
      return analysing ? "on" : "connecting";
    case "starting":
      return "starting";
    case "reconnecting":
      return "silent";
    case "stopping":
      return "stopping";
    case "failed":
    case "busy":
    case "limit":
      return state;
    default:
      return "off";
  }
}

export function detectionLabel(d: Detection, startingSince: number | null, now: number | null): CameraLabel {
  switch (d) {
    case "on":
      return { tone: "ok", text: "Detecting people", detail: "", attention: false };
    case "starting": {
      const t = elapsed(startingSince, now);
      return { tone: "busy", text: `Starting detection${t ? ` · ${t}` : ""}`, detail: "Video is live. Detection usually starts within a minute.", attention: false };
    }
    case "connecting":
      return { tone: "busy", text: "Connecting to detection…", detail: "", attention: false };
    case "stopping":
      return { tone: "busy", text: "Stopping detection…", detail: "", attention: false };
    case "busy":
      return { tone: "warn", text: "Video only · detection paused", detail: "Detection is in use by another browser right now. Your video still shows.", attention: true };
    case "limit":
      return { tone: "warn", text: "Video only · detection paused", detail: `Detection time for today is used up. Video still shows. Detection is available again at ${limitResetTime()}.`, attention: true };
    case "failed":
      return { tone: "bad", text: "Detection didn’t start", detail: "Video is live, but detection didn’t start. Try again.", attention: true };
    case "silent":
      return { tone: "warn", text: "Detection isn’t responding", detail: "Nothing is being checked right now. Trying again…", attention: true };
    default:
      return { tone: "warn", text: "Video only · detection off", detail: "", attention: true };
  }
}
