// Periods and summaries for the Analytics and Reports pages. Everything is worked out in the browser from saved
// incidents (GET /v1/incidents): the API has no summary endpoint. All days and hours are PKT (UTC+05:00).

import { cameraName, zoneName } from "./cameras";
import type { Incident } from "@/types/incident";

const PKT_OFFSET_MS = 5 * 3_600_000;
export const DAY_MS = 86_400_000;
const TZ = "Asia/Karachi";

/** Day number (days since 1970-01-01) of a moment, counted in PKT. */
export const pktDay = (ms: number) => Math.floor((ms + PKT_OFFSET_MS) / DAY_MS);
/** First moment of a PKT day number. */
export const dayStart = (day: number) => day * DAY_MS - PKT_OFFSET_MS;
/** PKT day number of a yyyy-mm-dd string, or null. */
export function dayFromInput(value: string): number | null {
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / DAY_MS) : null;
}
export const dayToInput = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

export interface Period {
  /** First and last PKT day, both included. */
  first: number;
  last: number;
}
export const periodDays = (p: Period) => p.last - p.first + 1;
export const periodRange = (p: Period) => ({
  from: new Date(dayStart(p.first)).toISOString(),
  to: new Date(dayStart(p.last + 1) - 1).toISOString(),
});
/** The period of the same length just before this one. */
export const previousPeriod = (p: Period): Period => ({ first: p.first - periodDays(p), last: p.first - 1 });

const dayLong = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const dayShort = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" });
const hm = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dateTime = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** "18 Dec 2026" */
export const dayLabel = (day: number) => dayLong.format(new Date(day * DAY_MS));
/** "Wed 17 Dec" */
export const dayShortLabel = (day: number) => dayShort.format(new Date(day * DAY_MS));
/** "Wed" */
export const weekdayLabel = (day: number) => weekday.format(new Date(day * DAY_MS));
/** "09:42" in PKT */
export const timePKT = (iso: string) => hm.format(new Date(iso));
/** "18 Dec 2026 09:42" in PKT */
export const dateTimePKT = (iso: string) => dateTime.format(new Date(iso)).replace(",", "");

/** "12 Dec 2026, 00:00 – 18 Dec 2026, 23:59 (UTC+05:00)" */
export function periodText(p: Period): string {
  if (p.first === p.last) return `${dayLabel(p.first)}, 00:00 – 23:59 (UTC+05:00)`;
  return `${dayLabel(p.first)}, 00:00 – ${dayLabel(p.last)}, 23:59 (UTC+05:00)`;
}

export const inPeriod = (i: Incident, p: Period) => {
  const d = pktDay(Date.parse(i.occurred_at));
  return d >= p.first && d <= p.last;
};

/** Two digits for small counts, as in the design: 2 → "02". */
export const pad2 = (n: number) => (n < 10 ? `0${n}` : `${n}`);

/** "6 min", "2 h 14 min", "3 d 4 h". */
export function durationText(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Time from the incident to its acknowledgement, when both are known. */
export const ackDelay = (i: Incident): number | null =>
  i.status === "acknowledged" && i.acknowledged_at ? Math.max(0, Date.parse(i.acknowledged_at) - Date.parse(i.occurred_at)) : null;

export interface CountRow {
  key: string;
  label: string;
  count: number;
}

/** Incidents per zone (with its camera), most first. */
export function byZone(items: Incident[]): (CountRow & { zone: string; camera: string })[] {
  const map = new Map<string, { zone: string; camera: string; count: number }>();
  for (const i of items) {
    const key = `${i.zone_id}|${i.camera_id}`;
    const row = map.get(key) ?? { zone: i.zone_id ?? "", camera: i.camera_id, count: 0 };
    row.count++;
    map.set(key, row);
  }
  return [...map.entries()]
    .map(([key, r]) => ({ key, ...r, label: `${zoneName(r.zone)} · ${cameraName(r.camera)}` }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Counts grouped by one field, most first. */
export function countBy(items: Incident[], field: (i: Incident) => string, label: (key: string) => string): CountRow[] {
  const map = new Map<string, number>();
  for (const i of items) map.set(field(i), (map.get(field(i)) ?? 0) + 1);
  return [...map.entries()].map(([key, count]) => ({ key, label: label(key), count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export interface DayCount {
  day: number;
  newCount: number;
  acknowledged: number;
}

/** One entry per day of the period, including days without incidents. */
export function byDay(items: Incident[], p: Period): DayCount[] {
  const days: DayCount[] = [];
  for (let d = p.first; d <= p.last; d++) days.push({ day: d, newCount: 0, acknowledged: 0 });
  for (const i of items) {
    const row = days[pktDay(Date.parse(i.occurred_at)) - p.first];
    if (!row) continue;
    if (i.status === "new") row.newCount++;
    else row.acknowledged++;
  }
  return days;
}

/** Monday-first weekday (0–6) and hour (0–23) of an incident, in PKT. */
export function weekHour(i: Incident): { weekday: number; hour: number } {
  const local = Date.parse(i.occurred_at) + PKT_OFFSET_MS;
  const day = Math.floor(local / DAY_MS);
  return { weekday: (day + 3) % 7, hour: Math.floor((local % DAY_MS) / 3_600_000) };
}

/** 7 × 24 counts, Monday first. */
export function weekHourGrid(items: Incident[]): number[][] {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const i of items) {
    const { weekday: w, hour } = weekHour(i);
    grid[w][hour]++;
  }
  return grid;
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAYS_LONG = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];

/** One plain sentence about when most entries happen, e.g. "Most entries happen on weekdays between 13:00 and 16:00." */
export function patternSentence(grid: number[][]): string {
  const total = grid.flat().reduce((a, b) => a + b, 0);
  if (!total) return "";
  // The busiest 3-hour window across all days.
  const hours = Array.from({ length: 24 }, (_, h) => grid.reduce((a, row) => a + row[h], 0));
  let best = 0;
  let bestSum = -1;
  for (let h = 0; h < 24; h++) {
    const sum = hours[h] + hours[(h + 1) % 24] + hours[(h + 2) % 24];
    if (sum > bestSum) {
      bestSum = sum;
      best = h;
    }
  }
  const window = `between ${String(best).padStart(2, "0")}:00 and ${String((best + 3) % 24).padStart(2, "0")}:00`;
  const days = grid.map((row) => row.reduce((a, b) => a + b, 0));
  const weekdays = days.slice(0, 5).reduce((a, b) => a + b, 0);
  const top = days.indexOf(Math.max(...days));
  const when = weekdays / total >= 0.8 ? "on weekdays" : days[top] / total >= 0.4 ? `on ${WEEKDAYS_LONG[top]}` : "across the week";
  return `Most entries happen ${when} ${window}.`;
}

/** The cameras an operator can choose, from saved incidents plus the known monitored camera. */
export function cameraOptions(items: Incident[], known: string[]): string[] {
  return [...new Set([...known, ...items.map((i) => i.camera_id)])].sort((a, b) => cameraName(a).localeCompare(cameraName(b)));
}
export const zoneOptions = (items: Incident[]): string[] => [...new Set(items.flatMap((i) => (i.zone_id ? [i.zone_id] : [])))].sort((a, b) => zoneName(a).localeCompare(zoneName(b)));
