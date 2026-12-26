"use client";

import type { FeedState } from "./FeedCard";
import { MONITORED_CAMERA, RECORDED_CAMERAS } from "@/lib/cameras";
import { useLiveMonitored } from "@/lib/liveStatus";

/**
 * Title, operations status and one row of camera counts. Only the monitored camera can be live, preview or in need
 * of attention. The clock is in the header.
 */
export default function MonitoringOverview({ feed, signedIn, checking = false, streaming }: { feed: FeedState; signedIn: boolean; checking?: boolean; streaming: boolean }) {
  const devices = useLiveMonitored() ?? 0; // phones and laptops the GPU worker is analysing
  const monitored = MONITORED_CAMERA ? 1 : 0;
  const state = monitored && signedIn ? feed : null;
  const attention = state === "stale" || state === "offline";
  // "Live operations" needs both: updates arriving, and a picture from the monitored camera.
  const running = streaming && (state === "live" || state === "preview");
  const status = checking ? "Connecting" : !signedIn ? "Signed out" : !streaming ? "Reconnecting" : running ? "Live operations" : !monitored ? "No live camera" : attention ? "Camera needs attention" : "Connecting";
  const live = devices + (state === "live" ? 1 : 0);
  const counts = [
    { value: monitored + RECORDED_CAMERAS.length, label: "cameras", title: `${monitored} monitored · ${RECORDED_CAMERAS.length} recorded`, tone: "" },
    { value: live, label: "live", title: live ? "Connected · real time" : state === "connecting" ? "Connecting…" : "No live stream connected", tone: live ? "text-ui-ok" : "" },
    { value: state === "preview" ? 1 : 0, label: "preview", title: "Preview refreshes every second", tone: state === "preview" ? "text-ui-accent" : "" },
    { value: attention ? 1 : 0, label: attention ? (state === "stale" ? "stale" : "offline") : "need attention", title: attention ? undefined : "No stale or offline cameras", tone: attention ? "warn" : "" },
  ];

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <h1 className="text-[22px] font-semibold leading-8 sm:text-[26px]">Live monitoring</h1>
      <p
        className={`flex h-7 items-center gap-2 rounded-full px-3 text-[11px] font-semibold uppercase leading-[14px] ${running ? "bg-ui-ok-bg text-ui-ok" : "bg-ui-warn-bg text-ui-warn"}`}
        role="status"
        data-testid="operations-status"
      >
        <span className="size-1.5 rounded-full bg-current" />
        {status}
      </p>
      <dl className="flex w-full flex-wrap gap-1.5 sm:gap-2 lg:ml-auto lg:w-auto">
        {counts.map((c) => (
          <div
            key={c.label}
            title={c.title}
            className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs sm:h-9 sm:px-3 ${c.tone === "warn" ? "bg-ui-warn-bg text-ui-warn" : "bg-ui-panel text-ui-muted"}`}
          >
            <dt>{c.label}</dt>
            <dd className={`-order-1 text-sm font-semibold tabular-nums ${c.tone === "warn" ? "" : c.tone || "text-ui-text"}`}>{c.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
