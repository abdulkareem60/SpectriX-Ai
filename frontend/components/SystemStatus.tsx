"use client";

import { useEffect, useState } from "react";
import { checkHealth } from "@/lib/api";

const POLL_MS = 15_000;

/** Whether the SpectriX Ai service answers. Cameras report their own state on their tiles. */
export default function SystemStatus({ compact = false }: { compact?: boolean }) {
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
    <span role="status" data-testid="system-status" title={ok ? "System operational" : undefined} className={`inline-flex items-center gap-2 whitespace-nowrap text-xs ${ok === false ? "shrink-0 text-ui-danger" : "min-w-0 text-ui-muted"}`}>
      <span className={`size-2 shrink-0 rounded-full md:size-1.5 ${ok ? "bg-ui-ok" : ok === false ? "bg-ui-danger" : "bg-ui-dim"}`} />
      <span className={ok === false ? "" : `truncate ${compact ? "max-md:sr-only" : ""}`}>
        {ok ? "System operational" : ok === false ? (compact ? <><span className="md:hidden" aria-hidden>Offline</span><span className="max-md:sr-only">Service unavailable · reconnecting</span></> : "Service unavailable · reconnecting") : "Checking status…"}
      </span>
    </span>
  );
}
