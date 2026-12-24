"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useAuth } from "../AuthProvider";
import { useConsoleData } from "../console/ConsoleData";
import { fetchMonitoring, fetchTeam } from "@/lib/api";
import type { Team, WatchedCamera } from "@/types/team";

const POLL_MS = 10_000;

interface ResponseData {
  /** Cameras the server is receiving analysed frames for, or has stopped receiving them for. null: not known. */
  cameras: WatchedCamera[] | null;
  team: Team | null;
  reloadTeam: () => Promise<void>;
}

const Context = createContext<ResponseData>({ cameras: null, team: null, reloadTeam: async () => undefined });

/** The team and what is being watched, once for the whole console. An answer that can't be read is "not known". */
export function ResponseDataProvider({ children }: { children: React.ReactNode }) {
  const { state: auth, getToken } = useAuth();
  const { live } = useConsoleData();
  const uid = auth.status === "signed-in" ? auth.user.uid : null;
  const [cameras, setCameras] = useState<WatchedCamera[] | null>(null);
  const [team, setTeam] = useState<Team | null>(null);

  const reloadTeam = useCallback(async () => {
    try {
      setTeam(await fetchTeam(await getToken()));
    } catch {
      setTeam(null);
    }
  }, [getToken]);

  useEffect(() => {
    if (!uid) return;
    let current = true;
    const read = async () => {
      const found = await getToken().then(fetchMonitoring).catch(() => null);
      if (current) setCameras(found);
    };
    void read();
    queueMicrotask(() => void reloadTeam());
    const timer = setInterval(() => void read(), POLL_MS);
    const off = live?.onMonitoring(() => void read());
    return () => {
      current = false;
      clearInterval(timer);
      off?.();
      setCameras(null);
    };
  }, [uid, getToken, live, reloadTeam]);

  const value = useMemo(() => ({ cameras, team, reloadTeam }), [cameras, team, reloadTeam]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const useResponseData = () => useContext(Context);
