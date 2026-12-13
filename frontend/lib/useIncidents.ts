"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import type { Incident, IncidentStatus } from "@/types/incident";
import { ApiError, listIncidents } from "./api";
import type { LiveStream } from "./live";

export type IncidentsState =
  | { phase: "loading" }
  | { phase: "config-error"; problems: string[] }
  | { phase: "signed-out" }
  | { phase: "error"; error: ApiError }
  | { phase: "ready"; items: Incident[]; nextCursor: string | null; loadedAt: Date };

interface Options {
  limit: number;
  status?: IncidentStatus;
  cameraId?: string;
  /** RFC 3339, both inclusive. Pass stable strings: a new value starts a new request. */
  occurredFrom?: string;
  occurredTo?: string;
  /** Re-fetch the first page this often while the page is open. 0 = never. */
  refreshMs?: number;
  /** Re-fetch at once when the live stream pushes an incident, and after it (re)connects. */
  live?: LiveStream | null;
}

/**
 * Loads incidents for the signed-in operator. A failed request always ends in the "error" phase:
 * stale items are dropped rather than shown as if they were current.
 */
export function useIncidents({ limit, status, cameraId, occurredFrom, occurredTo, refreshMs = 0, live = null }: Options) {
  const { state: auth, getToken } = useAuth();
  const [state, setState] = useState<IncidentsState>({ phase: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  const requestId = useRef(0);

  const query = useMemo(
    () => ({ limit, status, camera_id: cameraId, occurred_from: occurredFrom, occurred_to: occurredTo }),
    [limit, status, cameraId, occurredFrom, occurredTo],
  );

  const toError = (err: unknown): ApiError =>
    err instanceof ApiError ? err : new ApiError("server", err instanceof Error ? err.message : "Unknown error.");

  const load = useCallback(
    async (showSpinner: boolean) => {
      const id = ++requestId.current;
      if (showSpinner) setState({ phase: "loading" });
      try {
        const token = await getToken();
        const page = await listIncidents(token, query);
        if (id === requestId.current) {
          setState({ phase: "ready", items: page.items, nextCursor: page.next_cursor, loadedAt: new Date() });
        }
      } catch (err) {
        if (id === requestId.current) setState({ phase: "error", error: toError(err) });
      }
    },
    [getToken, query],
  );

  const authKey =
    auth.status === "signed-in" ? `in:${auth.user.uid}` : auth.status === "config-error" ? "config" : auth.status;

  useEffect(() => {
    if (auth.status !== "signed-in") return;
    queueMicrotask(() => void load(true));
    if (!refreshMs) return;
    const timer = setInterval(() => void load(false), refreshMs);
    return () => clearInterval(timer);
    // authKey changes on sign-in/out or a different user; `auth` itself changes on every token refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authKey, load, refreshMs]);

  // Pushed alerts: refresh right away instead of waiting for the next periodic refresh.
  useEffect(() => {
    if (!live || auth.status !== "signed-in") return;
    const offIncident = live.onIncident(() => void load(false));
    const offStatus = live.onStatus((s) => {
      if (s === "open") void load(false); // anything pushed while disconnected was not replayed
    });
    return () => {
      offIncident();
      offStatus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, authKey, load]);

  const loadMore = useCallback(async () => {
    if (state.phase !== "ready" || !state.nextCursor) return;
    const id = requestId.current;
    setLoadingMore(true);
    try {
      const token = await getToken();
      const page = await listIncidents(token, { ...query, cursor: state.nextCursor });
      if (id === requestId.current) {
        setState({ phase: "ready", items: [...state.items, ...page.items], nextCursor: page.next_cursor, loadedAt: new Date() });
      }
    } catch (err) {
      if (id === requestId.current) setState({ phase: "error", error: toError(err) });
    } finally {
      setLoadingMore(false);
    }
  }, [getToken, query, state]);

  /** Puts an incident the API just returned (e.g. after acknowledging) into the list without a new request. */
  const applyUpdate = useCallback(
    (incident: Incident) => {
      setState((s) => {
        if (s.phase !== "ready") return s;
        const keep = !status || incident.status === status;
        return { ...s, items: keep ? s.items.map((i) => (i.id === incident.id ? incident : i)) : s.items.filter((i) => i.id !== incident.id) };
      });
    },
    [status],
  );

  // Auth decides the phase until a signed-in request has been made.
  let view: IncidentsState = state;
  if (auth.status === "loading") view = { phase: "loading" };
  else if (auth.status === "config-error") view = { phase: "config-error", problems: auth.problems };
  else if (auth.status === "signed-out") view = { phase: "signed-out" };

  return { state: view, reload: () => load(true), loadMore, loadingMore, applyUpdate };
}
