"use client";

import { useEffect, useState } from "react";
import { checkHealth } from "@/lib/api";
import { everyWhileVisible } from "@/lib/visibleTimer";

const POLL_MS = 15_000;

/** Whether the SpectriX Ai service answers. Cameras report their own state on their tiles. */
export default function SystemStatus({ compact = false }: { compact?: boolean }) {
  const [ok, setOk] = useState<boolean | null>(null);
  const [limit, setLimit] = useState(false); // the database's usage limit is used up: not an outage, it resets

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const run = async () => {
      const result = await checkHealth(controller.signal).catch(() => null);
      if (!cancelled && result) {
        setOk(result.ok);
        setLimit(!result.ok && result.error.code === "storage_limit_reached");
      }
    };
    void run();
    const stop = everyWhileVisible(() => void run(), POLL_MS);
    return () => {
      cancelled = true;
      controller.abort();
      stop();
    };
  }, []);

  const down = limit ? "Database limit reached · retrying" : "Service unavailable · reconnecting";
  return (
    <span role="status" data-testid="system-status" title={ok ? "System operational" : undefined} className={`inline-flex items-center gap-2 whitespace-nowrap text-xs ${ok === false ? "shrink-0 text-ui-danger" : "min-w-0 text-ui-muted"}`}>
      <span className={`size-2 shrink-0 rounded-full md:size-1.5 ${ok ? "bg-ui-ok" : ok === false ? "bg-ui-danger" : "bg-ui-dim"}`} />
      <span className={ok === false ? "" : `truncate ${compact ? "max-md:sr-only" : ""}`}>
        {ok ? "System operational" : ok === false ? (compact ? <><span className="md:hidden" aria-hidden>{limit ? "Limit reached" : "Offline"}</span><span className="max-md:sr-only">{down}</span></> : down) : "Checking status…"}
      </span>
    </span>
  );
}
