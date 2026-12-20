"use client";

import { useSyncExternalStore } from "react";

// How many phone or laptop cameras the GPU worker is analysing right now. Its reports arrive over LiveKit in the
// dashboard's live panel, not over the API's detection stream, so the panel shares the number with the sidebar and the
// counters here. null: the panel is not open, so this page cannot tell.
export const LIVE_ENABLED = !!(process.env.NEXT_PUBLIC_LIVE_CONTROL_URL ?? "").trim(); // same switch as LIVE_CONTROL_URL, without loading the video library
let cameras: number | null = null;
const listeners = new Set<() => void>();

export function setLiveMonitored(n: number | null) {
  if (n === cameras) return;
  cameras = n;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export const useLiveMonitored = () =>
  useSyncExternalStore(
    subscribe,
    () => cameras,
    () => null,
  );
