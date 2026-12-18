"use client";

import { useSyncExternalStore } from "react";

// All times in the console are shown in Asia/Karachi (PKT, UTC+5, no daylight saving).
const TZ = "Asia/Karachi";
const PKT_OFFSET_MS = 5 * 3_600_000;
const DAY_MS = 86_400_000;

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "2-digit", month: "short", year: "numeric" });

type When = string | number | Date | null | undefined;

function format(f: Intl.DateTimeFormat, when: When): string {
  if (when === null || when === undefined) return "—";
  const d = new Date(when);
  return isNaN(d.getTime()) ? "—" : f.format(d);
}

/** 14:31:52 */
export const clockPKT = (when: When) => format(clock, when);
/** 25 Nov 2026 */
export const dayPKT = (when: When) => format(day, when);

/** "16 sec ago". Clock differences can put an event slightly in the future: shown as "just now". */
export function agoText(when: string, now: number): string {
  const s = Math.round((now - Date.parse(when)) / 1000);
  if (!Number.isFinite(s)) return "";
  if (s < 5) return "just now";
  if (s < 60) return `${s} sec ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

/** First and last moment of the PKT days `fromOffset`..`toOffset` relative to today (0 = today, -1 = yesterday). */
export function pktDays(now: number, fromOffset: number, toOffset: number): { from: string; to: string } {
  const today = Math.floor((now + PKT_OFFSET_MS) / DAY_MS);
  return {
    from: new Date((today + fromOffset) * DAY_MS - PKT_OFFSET_MS).toISOString(),
    to: new Date((today + toOffset + 1) * DAY_MS - PKT_OFFSET_MS - 1).toISOString(),
  };
}

// One shared one-second clock for every component that shows the time.
const listeners = new Set<() => void>();
let current = 0;
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(() => {
    current = Date.now();
    listeners.forEach((l) => l());
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      timer = undefined;
      current = 0;
    }
  };
}

/** The current time in ms, updated every second; null while rendering on the server. */
export function useNow(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => (current ||= Date.now()),
    () => null,
  );
}
