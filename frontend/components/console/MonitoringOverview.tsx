"use client";

import type { FeedState } from "./FeedCard";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { clockPKT, useNow } from "@/lib/time";

/** Title, clock and the four counters. They count only what this page can see: the API reports no camera status. */
export default function MonitoringOverview({ feed, streaming }: { feed: FeedState; streaming: boolean }) {
  const now = useNow();
  const has = !!PREVIEW_CAMERA_ID;
  const attention = has && (feed === "stale" || feed === "offline");
  const tiles = [
    { value: has ? 1 : 0, label: "Cameras configured", note: has ? "Set for this dashboard" : "None set for this dashboard", tone: "text-ui-text" },
    {
      value: has && feed === "live" ? 1 : 0,
      label: "Live streams",
      note: feed === "live" ? "Connected · real time" : has && feed === "connecting" ? "Connecting…" : "Not connected",
      tone: "text-ui-ok",
    },
    { value: has && feed === "preview" ? 1 : 0, label: "Preview cameras", note: "Refresh about every second", tone: "text-ui-accent" },
    { value: attention ? 1 : 0, label: "Cameras need attention", note: !attention ? "None stale or offline" : feed === "stale" ? "1 stale feed" : "1 offline", tone: "text-ui-warn" },
  ];
  return (
    <div className="mb-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-[34px] sm:text-[28px]">Live monitoring</h1>
          <p className="mt-2 text-[13px] leading-4 text-ui-muted">Your site, in view. Stay on top of every signal.</p>
        </div>
        <div className="sm:text-right">
          <p className={`flex items-center gap-2 text-[10px] font-semibold sm:justify-end ${streaming ? "text-ui-ok" : "text-ui-warn"}`}>
            <span className="size-1.5 rounded-full bg-current" />
            {streaming ? "LIVE ALERTS" : "ALERTS NOT CONNECTED"}
          </p>
          <p className="mt-2 text-xl font-medium leading-6 tabular-nums">
            {now ? clockPKT(now) : "--:--:--"} <span className="text-[11px] text-ui-muted">PKT</span>
          </p>
        </div>
      </div>
      <dl className="mt-6 grid grid-cols-2 gap-3 sm:mt-[30px] sm:gap-6 xl:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="flex min-h-[82px] flex-col gap-x-5 gap-y-1 rounded-[10px] bg-ui-panel px-[18px] py-3.5 sm:flex-row">
            <dt className="text-[13px] font-medium leading-4 sm:mt-0.5">
              {t.label}
              <span className="mt-2 block text-[11px] font-normal leading-[13px] text-ui-muted">{t.note}</span>
            </dt>
            <dd className={`-order-1 text-[28px] font-semibold leading-[34px] tabular-nums ${t.tone}`}>{String(t.value).padStart(2, "0")}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
