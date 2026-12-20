"use client";

import { useState } from "react";
import { quietButton } from "@/components/StatePanel";
import { usePeopleNow } from "@/lib/liveStatus";
import type { LiveStream } from "@/lib/live";
import type { DetectionStatus } from "@/lib/useDetectionStatus";
import { useTodayEntries } from "@/lib/useTodayEntries";

const SHOWN_ZONES = 4;

/** How many people are inside restricted zones now, and how many times somebody entered one today. */
export default function PeopleCount({ live, detection, cameraId }: { live: LiveStream | null; detection: DetectionStatus; cameraId: string }) {
  const devices = usePeopleNow();
  const { state: today, reload } = useTodayEntries(live);
  const [all, setAll] = useState(false);

  // A camera sent by a local worker reports over the API's stream instead; never count one camera twice.
  const cameras = [...devices];
  if (detection.active && !devices.some((d) => d.camera === cameraId))
    cameras.push({ camera: cameraId, inView: detection.people, inZone: detection.zones.length ? detection.inZone : null });
  const zoned = cameras.filter((c) => c.inZone !== null);
  const inside = zoned.reduce((sum, c) => sum + (c.inZone ?? 0), 0);
  const inView = cameras.reduce((sum, c) => sum + c.inView, 0);
  const zones = today.phase === "ready" ? today.zones : [];

  return (
    <section aria-label="People count" data-testid="people-count" className="mb-7 rounded-[10px] border border-ui-line bg-ui-panel p-4 sm:p-5">
      <h2 className="text-[17px] font-semibold leading-[21px]">People count</h2>
      <dl className="mt-4 grid gap-5 sm:grid-cols-2">
        <div className="flex gap-4">
          <dd data-testid="inside-now" className={`min-w-[44px] text-[34px] font-semibold leading-[38px] tabular-nums ${!zoned.length ? "text-ui-muted" : inside ? "text-ui-danger-text" : "text-ui-ok"}`}>
            {zoned.length ? inside : "–"}
          </dd>
          <dt className="text-[13px] font-medium leading-4">
            Inside restricted zones now
            <span className="mt-[7px] block text-[11px] font-normal leading-[15px] text-ui-muted">
              {!cameras.length
                ? "No camera is being monitored"
                : !zoned.length
                  ? `No zone on the monitored camera · ${inView} in view`
                  : `${inView} in view on ${cameras.length} ${cameras.length === 1 ? "camera" : "cameras"}`}
            </span>
          </dt>
        </div>
        <div className="flex gap-4">
          <dd data-testid="entries-today" className={`min-w-[44px] text-[34px] font-semibold leading-[38px] tabular-nums ${today.phase === "ready" ? "text-ui-text" : "text-ui-muted"}`}>
            {today.phase === "ready" ? `${today.total}${today.truncated ? "+" : ""}` : "–"}
          </dd>
          <dt className="text-[13px] font-medium leading-4">
            Entries today
            <span className="mt-[7px] block text-[11px] font-normal leading-[15px] text-ui-muted">
              {today.phase === "loading" ? "Loading…" : today.phase === "error" ? today.error.message : "Since midnight. Someone who enters twice counts twice."}
            </span>
            {today.phase === "error" && (
              <button type="button" onClick={reload} className={`mt-2 ${quietButton}`}>
                Try again
              </button>
            )}
          </dt>
        </div>
      </dl>
      {zones.length > 0 && (
        <ul className="mt-4 border-t border-ui-line pt-2" aria-label="Entries today by zone" data-testid="entries-by-zone">
          {(all ? zones : zones.slice(0, SHOWN_ZONES)).map((z) => (
            <li key={z.key} className="flex items-center justify-between gap-4 py-1.5 text-xs">
              <span className="min-w-0 truncate">
                {z.zone} <span className="text-ui-muted">· {z.camera}</span>
              </span>
              <span className="font-semibold tabular-nums">{z.count}</span>
            </li>
          ))}
        </ul>
      )}
      {zones.length > SHOWN_ZONES && (
        <button type="button" onClick={() => setAll(!all)} aria-expanded={all} className="mt-1 h-9 text-[11px] font-medium text-ui-accent max-sm:h-11">
          {all ? "Show fewer zones" : `Show all ${zones.length} zones`}
        </button>
      )}
    </section>
  );
}
