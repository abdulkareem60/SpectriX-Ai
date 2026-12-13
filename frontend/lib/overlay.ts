import type { DetectedPerson } from "./live";

/**
 * Which boxes to draw on a video frame.
 *
 * Detection runs on a few frames per second while the video shows about 30. Every analysed frame carries the
 * time the worker received it (`t`); every video frame has the time the browser received it. Both come from the
 * same relay, so (after the offset measured for this setup) equal times mean the same picture:
 *
 * - interpolated: the video frame lies between two analysed frames -> boxes are blended between them (exact
 *   positions at both ends). This needs the video to be shown a little later than it arrives ("aligned" mode).
 * - predicted: the video frame is newer than the newest analysed frame -> each box moves on along its last
 *   measured velocity for at most `maxPredictMs`.
 * - stale: the newest analysed frame is older than that -> no boxes are drawn, rather than boxes left behind.
 *
 * Boxes are display only. Alerts are decided by the worker from real detections and never from these boxes.
 */
export interface TimedDetections {
  t: number; // ms, worker receive time of the analysed frame
  people: DetectedPerson[];
}

export interface DrawnBox {
  track_id: number;
  box: [number, number, number, number];
  in_zone: boolean;
  score: number; // from the nearest analysed frame, never estimated
}

export type OverlayState = "interpolated" | "predicted" | "stale" | "none";

export interface OverlayOptions {
  maxPredictMs: number; // how far boxes may be moved on past the newest analysed frame
  maxGapMs: number; // analysed frames further apart than this are not blended (e.g. after a pause)
}

export const DEFAULT_OVERLAY: OverlayOptions = { maxPredictMs: 400, maxGapMs: 1200 };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function lerpBox(a: DetectedPerson["box"], b: DetectedPerson["box"], k: number): DrawnBox["box"] {
  return [0, 1, 2, 3].map((i) => clamp01(a[i] + (b[i] - a[i]) * k)) as DrawnBox["box"];
}

/**
 * Add an analysed frame, keeping the list sorted by time: the worker's sends overlap, so frames can arrive slightly
 * out of order. A frame more than `resetMs` older than the newest means the clock jumped: start again.
 */
export function insertDetections(frames: TimedDetections[], item: TimedDetections, resetMs = 3000): void {
  if (frames.length && item.t < frames[frames.length - 1].t - resetMs) frames.length = 0;
  const i = lastAtOrBefore(frames, item.t);
  if (i >= 0 && frames[i].t === item.t) frames[i] = item;
  else frames.splice(i + 1, 0, item);
}

/** Index of the last entry with t <= time, or -1. `frames` is sorted by t. */
function lastAtOrBefore(frames: TimedDetections[], time: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= time) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function predictFrom(frames: TimedDetections[], i: number, time: number, opts: OverlayOptions): DrawnBox[] {
  const cur = frames[i];
  const prev = i > 0 && cur.t - frames[i - 1].t <= opts.maxGapMs ? frames[i - 1] : null;
  const dt = Math.min(time - cur.t, opts.maxPredictMs);
  return cur.people.map((p) => {
    const before = prev?.people.find((q) => q.track_id === p.track_id);
    if (!before || dt <= 0) return { track_id: p.track_id, box: p.box, in_zone: p.in_zone, score: p.score };
    const span = cur.t - prev!.t;
    const k = 1 + dt / span; // continue the straight line through the last two analysed positions
    return { track_id: p.track_id, box: lerpBox(before.box, p.box, k), in_zone: p.in_zone, score: p.score };
  });
}

export function boxesAt(
  frames: TimedDetections[],
  time: number,
  opts: OverlayOptions = DEFAULT_OVERLAY,
): { boxes: DrawnBox[]; state: OverlayState; ageMs: number } {
  const i = lastAtOrBefore(frames, time);
  if (i < 0) return { boxes: [], state: "none", ageMs: Infinity };
  const cur = frames[i];
  const age = time - cur.t;
  const next = frames[i + 1];
  if (next && next.t - cur.t <= opts.maxGapMs) {
    const k = (time - cur.t) / (next.t - cur.t);
    const boxes: DrawnBox[] = [];
    for (const p of cur.people) {
      const q = next.people.find((n) => n.track_id === p.track_id);
      if (q) boxes.push({ track_id: p.track_id, box: lerpBox(p.box, q.box, k), in_zone: k < 0.5 ? p.in_zone : q.in_zone, score: k < 0.5 ? p.score : q.score });
      else if (k < 0.5) boxes.push({ track_id: p.track_id, box: p.box, in_zone: p.in_zone, score: p.score });
    }
    for (const q of next.people) {
      if (k >= 0.5 && !cur.people.some((p) => p.track_id === q.track_id)) boxes.push({ track_id: q.track_id, box: q.box, in_zone: q.in_zone, score: q.score });
    }
    return { boxes, state: "interpolated", ageMs: age };
  }
  if (age > opts.maxPredictMs) return { boxes: [], state: "stale", ageMs: age };
  return { boxes: predictFrom(frames, i, time, opts), state: "predicted", ageMs: age };
}
