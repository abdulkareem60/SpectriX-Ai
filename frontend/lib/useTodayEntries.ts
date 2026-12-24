"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import type { Incident } from "@/types/incident";
import { type ApiError, toApiError } from "./api";
import { dayStart, DAY_MS, pktDay } from "./insights";
import type { LiveStream } from "./live";
import { entriesByZone, mergeIncidents, type ZoneEntries } from "./peopleCount";
import { useNow } from "./time";
import { readPeriod } from "./useIncidentPeriod";

// Pushed incidents keep the count current, so today's list is read again only rarely: every read costs one database
// read per incident of the day.
const REFRESH_MS = 5 * 60_000;

export type TodayEntries =
  | { phase: "loading" }
  | { phase: "error"; error: ApiError }
  | { phase: "ready"; total: number; zones: ZoneEntries[]; truncated: boolean };

/** Zone entries since midnight (PKT). Starts again by itself at midnight. */
export function useTodayEntries(live: LiveStream | null): { state: TodayEntries; reload: () => void } {
  const { state: auth, getToken } = useAuth();
  const now = useNow();
  const day = now === null ? null : pktDay(now);
  const uid = auth.status === "signed-in" ? auth.user.uid : null;
  const [read, setRead] = useState<{ day: number; items: Incident[]; truncated: boolean } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [pushed, setPushed] = useState<ReadonlyMap<string, Incident>>(new Map());
  const requestId = useRef(0);

  const load = useCallback(async () => {
    if (day === null || !uid) return;
    const id = ++requestId.current;
    try {
      const result = await readPeriod(await getToken(), new Date(dayStart(day)).toISOString(), new Date(dayStart(day) + DAY_MS - 1).toISOString());
      if (id !== requestId.current) return;
      setRead({ day, ...result });
      setError(null);
    } catch (err) {
      if (id === requestId.current) setError(toApiError(err));
    }
  }, [day, uid, getToken]);

  useEffect(() => {
    queueMicrotask(() => void load());
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!live) return;
    const offIncident = live.onIncident(({ incident }) => {
      if (incident.event_type !== "restricted_zone_entry") return; // a drill, an SOS or a silent camera is not an entry
      setPushed((old) => ((old.get(incident.id)?.event_count ?? 0) >= incident.event_count ? old : new Map(old).set(incident.id, incident)));
    });
    const offStatus = live.onStatus((s) => {
      if (s === "open") void load(); // anything pushed while disconnected was not replayed
    });
    return () => {
      offIncident();
      offStatus();
    };
  }, [live, load]);

  const state = useMemo<TodayEntries>(() => {
    if (error) return { phase: "error", error }; // an old number must not look current
    if (!read || read.day !== day) return { phase: "loading" };
    const today = [...pushed.values()].filter((i) => pktDay(Date.parse(i.occurred_at)) === day);
    const zones = entriesByZone(mergeIncidents(read.items, today));
    return { phase: "ready", zones, total: zones.reduce((sum, z) => sum + z.count, 0), truncated: read.truncated };
  }, [error, read, day, pushed]);
  return { state, reload: () => void load() };
}
