/** Finds the capture time of the exact picture on screen, and the boxes that belong to it. */
import { TrackEvent } from "livekit-client";

const SAME_MS = 12; // two sizes of the same picture are labelled a few ms apart; pictures are at least 33 ms apart
const BETWEEN_MS = 250, HOLD_MS = 250;

export class FrameClock {
  constructor(track) {
    this.track = track;
    track.on(TrackEvent.TimeSyncUpdate, ({ rtpTimestamp }) => { this.rtp = rtpTimestamp; }); // only for browsers without rtpTimestamp below
  }
  /** Capture time in microseconds, or 0 when the picture carries no label. */
  capturedAt(rtpTimestamp) {
    const md = this.track.lookupFrameMetadata({ rtpTimestamp: rtpTimestamp ?? this.rtp });
    return md ? Number(md.userTimestamp) : 0;
  }
}

/** exact: detected on this picture. between: from the analysed pictures before and after. held: newest known boxes. Display only, never used for alerts. */
export function boxesFor(list, ts) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].t < ts) lo = mid + 1; else hi = mid; }
  const next = list[lo], prev = list[lo - 1], dn = next ? (next.t - ts) / 1000 : Infinity, dp = prev ? (ts - prev.t) / 1000 : Infinity;
  if (Math.min(dn, dp) <= SAME_MS) return { kind: "exact", people: (dn < dp ? next : prev).p };
  if (dn + dp <= BETWEEN_MS) {
    const a = dp / (dn + dp), after = new Map(next.p.map((p) => [p[0], p]));
    return { kind: "between", people: prev.p.map((p) => { const n = after.get(p[0]); return n ? [p[0], ...[1, 2, 3, 4].map((i) => p[i] + a * (n[i] - p[i])), p[5], p[6]] : p; }) };
  }
  if (dp <= HOLD_MS) return { kind: "held", people: prev.p };
  return { kind: "none", people: null };
}
