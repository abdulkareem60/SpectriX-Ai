// People counts for the dashboard. Nothing new is stored: "now" comes from the boxes the GPU worker already sends for
// every analysed picture, and "today" from saved incidents, whose `event_count` is the number of entries in them.

import type { Incident } from "@/types/incident";
import type { BoxFrame } from "./liveControl";
import { cameraName, zoneName } from "./cameras";

export interface PeopleNow {
  camera: string;
  inView: number;
  /** People inside any restricted zone of this camera; null when it has no zone (or its zones are still loading). */
  inZone: number | null;
}

const WINDOW_US = 1_000_000;
const MAX_FRAMES = 15; // also bounds the window when pictures carry no capture time

/** The middle value, so one picture with a missed or an extra person does not make the number jump. */
function middle(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** People in view and inside a zone over the last second of analysed pictures (`frames` sorted by capture time). */
export function countPeople(frames: BoxFrame[]): { inView: number; inZone: number } | null {
  const newest = frames[frames.length - 1];
  if (!newest) return null;
  const recent = frames.slice(-MAX_FRAMES).filter((f) => newest.t - f.t <= WINDOW_US);
  return { inView: middle(recent.map((f) => f.p.length)), inZone: middle(recent.map((f) => f.p.filter((p) => p[6]).length)) };
}

export interface ZoneEntries {
  key: string;
  zone: string;
  camera: string;
  count: number;
}

/** Entries per zone (with its camera), most first. An incident that was entered three times counts as 3. */
export function entriesByZone(items: Incident[]): ZoneEntries[] {
  const rows = new Map<string, ZoneEntries>();
  for (const i of items) {
    const key = `${i.camera_id}|${i.zone_id}`;
    const row = rows.get(key) ?? { key, zone: zoneName(i.zone_id), camera: cameraName(i.camera_id), count: 0 };
    row.count += i.event_count;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/** Adds pushed incidents to a list that was read earlier. Entries are only ever added, so the higher count is newer. */
export function mergeIncidents(read: Incident[], pushed: Iterable<Incident>): Incident[] {
  const all = new Map(read.map((i) => [i.id, i]));
  for (const p of pushed) if (p.event_count > (all.get(p.id)?.event_count ?? 0)) all.set(p.id, p);
  return [...all.values()];
}
