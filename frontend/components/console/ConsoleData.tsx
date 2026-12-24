"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../AuthProvider";
import { getPilot } from "@/lib/api";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { type LiveStream, type StreamStatus, useLiveStream, useStreamStatus } from "@/lib/live";
import { useIncidents } from "@/lib/useIncidents";
import type { Pilot } from "@/types/people";

// Alerts are pushed over the live stream as soon as they are stored; the periodic refresh is only a safety net
// (and the fallback while the stream is reconnecting).
const REFRESH_MS = 15_000;
const REFRESH_WHEN_LIVE_MS = 60_000;
const LIVE_CAMERAS = PREVIEW_CAMERA_ID ? [PREVIEW_CAMERA_ID] : [];
const NEW_COUNT_LIMIT = 100; // API maximum page size

interface ConsoleData {
  live: LiveStream | null;
  streamStatus: StreamStatus;
  refreshMs: number;
  /** Incidents nobody has acknowledged yet (newest 100). */
  unhandled: ReturnType<typeof useIncidents>;
  /** "3", "100+", or null while the number is not known. */
  newCount: string | null;
  /** Registered People in this browser: its camera, zone and spot, or null when it is not set up. */
  pilot: Pilot | null;
  setPilot: (pilot: Pilot | null) => void;
  /** Opens the help dialog. */
  openHelp: () => void;
}

const Context = createContext<ConsoleData | null>(null);

/** One live stream and one "new incidents" list for the whole console, so every page shows the same numbers. */
export function ConsoleDataProvider({ onHelp, children }: { onHelp: () => void; children: React.ReactNode }) {
  const live = useLiveStream(LIVE_CAMERAS);
  const streamStatus = useStreamStatus(live);
  const refreshMs = streamStatus === "open" ? REFRESH_WHEN_LIVE_MS : REFRESH_MS;
  const unhandled = useIncidents({ limit: NEW_COUNT_LIMIT, status: "new", refreshMs, live });
  const { state } = unhandled;
  const newCount = state.phase === "ready" ? `${state.items.length}${state.nextCursor ? "+" : ""}` : null;

  const { state: auth, getToken } = useAuth();
  const uid = auth.status === "signed-in" ? auth.user.uid : null;
  const [pilot, setPilot] = useState<Pilot | null>(null);
  useEffect(() => {
    if (!uid) return;
    let current = true;
    void (async () => {
      try {
        const p = await getPilot(await getToken());
        if (current) setPilot(p);
      } catch {
        /* incidents show without an identity status */
      }
    })();
    return () => {
      current = false;
    };
  }, [uid, getToken]);

  const help = useRef(onHelp);
  useEffect(() => {
    help.current = onHelp;
  });
  const openHelp = useCallback(() => help.current(), []);

  const value = useMemo(() => ({ live, streamStatus, refreshMs, unhandled, newCount, pilot, setPilot, openHelp }), [live, streamStatus, refreshMs, unhandled, newCount, pilot, openHelp]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useConsoleData(): ConsoleData {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("useConsoleData must be used inside <ConsoleDataProvider>.");
  return ctx;
}
