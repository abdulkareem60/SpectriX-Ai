"use client";

import { useEffect, useState } from "react";
import { checkHealth } from "@/lib/api";

const POLL_MS = 15_000;

/** Whether the SpectriX Ai service answers. Cameras report their own state on their tiles. */
export default function SystemStatus() {
  const [ok, setOk] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const run = async () => {
      const result = await checkHealth(controller.signal).catch(() => null);
      if (!cancelled && result) setOk(result.ok);
    };
    void run();
    const timer = setInterval(run, POLL_MS);
    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  return (
    <span role="status" data-testid="system-status" className={`inline-flex items-center gap-2 whitespace-nowrap text-xs ${ok === false ? "text-ui-danger" : "text-ui-muted"}`}>
      <span className={`size-1.5 shrink-0 rounded-full ${ok ? "bg-ui-ok" : ok === false ? "bg-ui-danger" : "bg-ui-dim"}`} />
      {ok ? "System operational" : ok === false ? "Service unavailable · reconnecting" : "Checking status…"}
    </span>
  );
}
