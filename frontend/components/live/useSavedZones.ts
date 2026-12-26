"use client";

import { useEffect, useState } from "react";
import { useAuth } from "../AuthProvider";
import { listZones } from "@/lib/api";
import type { SavedZones } from "@/lib/zoneState";

const REFRESH_MS = 30_000;

/** The saved zones of each camera in `cameras` (this browser's owner), kept fresh while the page is open. */
export function useSavedZones(cameras: string[]): Record<string, SavedZones> {
  const { state: auth, getToken } = useAuth();
  const signedIn = auth.status === "signed-in";
  const [zones, setZones] = useState<Record<string, SavedZones>>({});
  const key = [...new Set(cameras)].sort().join(",");

  useEffect(() => {
    if (!signedIn || !key) return;
    let alive = true;
    const load = async () => {
      let token: string;
      try {
        token = await getToken();
      } catch {
        return;
      }
      await Promise.all(
        key.split(",").map(async (cam) => {
          try {
            const list = await listZones(token, cam);
            if (alive) setZones((z) => ({ ...z, [cam]: { phase: "ready", zones: list } }));
          } catch {
            // Keep the last good answer through a passing failure.
            if (alive) setZones((z) => (z[cam]?.phase === "ready" ? z : { ...z, [cam]: { phase: "error" } }));
          }
        }),
      );
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    const onShow = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [signedIn, key, getToken]);

  return zones;
}
