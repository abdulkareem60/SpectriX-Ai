"use client";

import type { FeedState } from "./FeedCard";
import { MONITORED_CAMERA, RECORDED_CAMERAS } from "@/lib/cameras";
import { useLiveMonitored } from "@/lib/liveStatus";
import { clockPKT, useNow } from "@/lib/time";

const pad = (n: number) => String(n).padStart(2, "0");

/** Title, clock and the four counters. Only the monitored camera can be live, preview or in need of attention. */
export default function MonitoringOverview({ feed, signedIn, streaming }: { feed: FeedState; signedIn: boolean; streaming: boolean }) {
  const now = useNow();
  const devices = useLiveMonitored() ?? 0; // phones and laptops the GPU worker is analysing
  const monitored = MONITORED_CAMERA ? 1 : 0;
  const state = monitored && signedIn ? feed : null;
  const attention = state === "stale" || state === "offline";
  // "Live operations" needs both: updates arriving, and a picture from the monitored camera.
  const running = streaming && (state === "live" || state === "preview");
  const status = !signedIn ? "SIGNED OUT" : !streaming ? "RECONNECTING" : running ? "LIVE OPERATIONS" : !monitored ? "NO LIVE CAMERA" : attention ? "CAMERA NEEDS ATTENTION" : "CONNECTING";
  const tiles = [
    { value: monitored + RECORDED_CAMERAS.length, label: "Cameras configured", note: `${monitored} monitored · ${RECORDED_CAMERAS.length} recorded`, tone: "text-ui-text" },
    {
      value: devices + (state === "live" ? 1 : 0),
      label: "Live streams",
      note: devices || state === "live" ? "Connected · real time" : state === "connecting" ? "Connecting…" : "None connected",
      tone: "text-ui-ok",
    },
    { value: state === "preview" ? 1 : 0, label: "Preview camera", note: "Refreshes every second", tone: "text-ui-accent" },
    { value: attention ? 1 : 0, label: "Cameras need attention", note: !attention ? "No stale or offline cameras" : state === "stale" ? "1 stale feed" : "1 offline", tone: "text-ui-warn" },
  ];
  return (
    <div className="mb-4 sm:mb-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-semibold leading-[34px] sm:text-[28px]">Live monitoring</h1>
          <p className="mt-1.5 text-[13px] leading-5 text-ui-muted">Your site, in view. Stay on top of every signal.</p>
        </div>
        <div className="max-sm:flex max-sm:w-full max-sm:flex-row-reverse max-sm:items-center max-sm:justify-between sm:text-right">
          <p className={`flex items-center gap-2 text-[11px] font-semibold leading-[14px] sm:justify-end ${running ? "text-ui-ok" : "text-ui-warn"}`} role="status" data-testid="operations-status">
            <span className="size-1.5 rounded-full bg-current" />
            {status}
          </p>
          <p className="text-xl sm:mt-2 font-medium leading-6 tabular-nums">{now ? clockPKT(now) : "--:--:--"}</p>
        </div>
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="flex flex-col gap-x-4 gap-y-1 rounded-[10px] bg-ui-panel px-4 py-3.5 sm:flex-row sm:items-center">
            <dt className="text-[13px] font-medium leading-4">
              {t.label}
              <span className="mt-1 block text-xs font-normal leading-4 text-ui-muted">{t.note}</span>
            </dt>
            <dd className={`-order-1 min-w-[37px] text-[28px] font-semibold leading-[34px] tabular-nums ${t.tone}`}>{pad(t.value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
