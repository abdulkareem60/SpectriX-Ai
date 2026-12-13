"use client";

import { useEffect, useState } from "react";
import { checkHealth, type HealthResult } from "@/lib/api";

const POLL_MS = 15_000;

/** API connectivity (GET /health). This says nothing about cameras: it only shows whether the backend answers. */
export default function BackendStatus() {
  const [health, setHealth] = useState<HealthResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const run = async () => {
      const result = await checkHealth(controller.signal).catch(() => null);
      if (!cancelled && result) setHealth(result);
    };
    void run();
    const timer = setInterval(run, POLL_MS);
    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  let dot = "bg-ui-dim";
  let label = "API: checking…";
  let title = "Checking GET /health";
  if (health?.ok) {
    dot = "bg-ui-ok";
    label = "API connected";
    title = "GET /health answered OK, including its storage check.";
  } else if (health) {
    dot = "bg-ui-danger";
    title = health.error.message;
    label =
      health.error.kind === "config"
        ? "API not configured"
        : health.error.kind === "network"
          ? "API unreachable"
          : health.error.code === "storage_unavailable"
            ? "API up, storage down"
            : "API error";
  }

  return (
    <span
      role="status"
      title={title}
      data-testid="backend-status"
      className={`inline-flex items-center gap-2 text-xs ${health && !health.ok ? "text-ui-danger" : "text-ui-muted"}`}
    >
      <span className={`size-1.5 shrink-0 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
