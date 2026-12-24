"use client";

import { useEffect, useState } from "react";
import { useResponseData } from "./response/ResponseData";
import { checkHealth } from "@/lib/api";

const POLL_MS = 15_000;

/** Whether the SpectriX Ai service answers and whether anything is being watched: a running server that watches no
 * camera must not look like a safe site. */
export default function SystemStatus() {
  const [ok, setOk] = useState<boolean | null>(null);
  const { cameras } = useResponseData();
  const active = cameras?.filter((c) => c.state === "active").length ?? 0;
  const stopped = (cameras?.length ?? 0) - active;
  const watching = cameras === null ? "Service online" : stopped ? `${stopped} ${stopped === 1 ? "camera" : "cameras"} not watched` : active ? `Watching ${active} ${active === 1 ? "camera" : "cameras"}` : "Online · no camera watched";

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
    <span role="status" data-testid="system-status" className={`inline-flex items-center gap-2 whitespace-nowrap text-xs ${ok === false ? "text-ui-danger" : ok && stopped ? "text-ui-warn" : "text-ui-muted"}`}>
      <span className={`size-1.5 shrink-0 rounded-full ${ok ? (stopped ? "bg-ui-warn" : active ? "bg-ui-ok" : "bg-ui-dim") : ok === false ? "bg-ui-danger" : "bg-ui-dim"}`} />
      {ok ? watching : ok === false ? "Service unavailable · reconnecting" : "Checking status…"}
    </span>
  );
}
