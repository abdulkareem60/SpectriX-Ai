"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../AuthProvider";
import { listZones, toApiError } from "@/lib/api";
import type { Zone } from "@/types/zone";

export type ZonesState = { phase: "loading" } | { phase: "error"; message: string } | { phase: "ready"; zones: Zone[] };

export function useZones(cameraId: string) {
  const { state: auth, getToken } = useAuth();
  const signedIn = auth.status === "signed-in";
  const [state, setState] = useState<ZonesState>({ phase: "loading" });

  const reload = useCallback(async (): Promise<Zone[] | null> => {
    try {
      const zones = await listZones(await getToken(), cameraId);
      setState({ phase: "ready", zones });
      return zones;
    } catch (err) {
      setState({ phase: "error", message: toApiError(err).message });
      return null;
    }
  }, [cameraId, getToken]);

  useEffect(() => {
    if (signedIn && cameraId) queueMicrotask(() => void reload());
  }, [signedIn, cameraId, reload]);

  /** Puts a zone the API just returned into the list. */
  const apply = useCallback((zone: Zone) => {
    setState((s) =>
      s.phase === "ready"
        ? { ...s, zones: [...s.zones.filter((z) => z.zone_id !== zone.zone_id), zone].sort((a, b) => a.zone_id.localeCompare(b.zone_id)) }
        : s,
    );
  }, []);

  return { state, reload, apply };
}
