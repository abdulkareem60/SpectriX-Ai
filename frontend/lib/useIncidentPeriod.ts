"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import type { Incident } from "@/types/incident";
import { type ApiError, listIncidents, toApiError } from "./api";

/** The API returns at most 100 incidents per request and has no totals, so a period is read page by page up to this cap. */
export const PERIOD_LIMIT = 1000;

export type PeriodState =
  | { phase: "loading" }
  | { phase: "config-error" }
  | { phase: "signed-out" }
  | { phase: "error"; error: ApiError }
  | { phase: "ready"; items: Incident[]; truncated: boolean; loadedAt: Date };

/** Reads every saved incident that occurred between `from` and `to` (RFC 3339, inclusive), newest first. */
export async function readPeriod(token: string, from: string, to: string, signal?: AbortSignal): Promise<{ items: Incident[]; truncated: boolean }> {
  const items: Incident[] = [];
  let cursor: string | null = null;
  do {
    const page = await listIncidents(token, { event_type: "restricted_zone_entry", occurred_from: from, occurred_to: to, limit: 100, cursor }, signal);
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor && items.length < PERIOD_LIMIT);
  return { items: items.slice(0, PERIOD_LIMIT), truncated: !!cursor || items.length > PERIOD_LIMIT };
}

/** Saved incidents for one period. Pass stable strings: a new period starts a new read. */
export function useIncidentPeriod(from: string | null, to: string | null) {
  const { state: auth, getToken } = useAuth();
  const [state, setState] = useState<PeriodState>({ phase: "loading" });
  const requestId = useRef(0);

  const load = useCallback(async () => {
    if (!from || !to) return;
    const id = ++requestId.current;
    setState({ phase: "loading" });
    try {
      const token = await getToken();
      const result = await readPeriod(token, from, to);
      if (id === requestId.current) setState({ phase: "ready", ...result, loadedAt: new Date() });
    } catch (err) {
      if (id === requestId.current) setState({ phase: "error", error: toApiError(err) });
    }
  }, [from, to, getToken]);

  const authKey = auth.status === "signed-in" ? `in:${auth.user.uid}` : auth.status;
  useEffect(() => {
    if (auth.status !== "signed-in") return;
    queueMicrotask(() => void load());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authKey, load]);

  /** Puts an incident the API just returned (after acknowledging) into the period without a new read. */
  const applyUpdate = useCallback((incident: Incident) => {
    setState((s) => (s.phase === "ready" ? { ...s, items: s.items.map((i) => (i.id === incident.id ? incident : i)) } : s));
  }, []);

  let view: PeriodState = state;
  if (auth.status === "loading") view = { phase: "loading" };
  else if (auth.status === "config-error") view = { phase: "config-error" };
  else if (auth.status === "signed-out") view = { phase: "signed-out" };
  return { state: view, reload: load, applyUpdate };
}
