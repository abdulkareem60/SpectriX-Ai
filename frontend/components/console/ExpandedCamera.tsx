"use client";

import { useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import IncidentsStateMessage from "../IncidentsStateMessage";
import Select from "../Select";
import type { DetectionStatus } from "@/lib/useDetectionStatus";
import type { IncidentsState } from "@/lib/useIncidents";
import { cameraCode, cameraName, zoneName } from "@/lib/cameras";
import { eventLabel, shortId } from "@/lib/incidents";
import { agoText, clockPKT, useNow } from "@/lib/time";
import type { Incident } from "@/types/incident";

const panel = "rounded-[10px] bg-ui-panel p-5";
const WINDOWS = [
  { minutes: 15, label: "Last 15 minutes" },
  { minutes: 60, label: "Last hour" },
  { minutes: 1440, label: "Last 24 hours" },
];

interface CameraPanelsProps {
  state: IncidentsState;
  detection: DetectionStatus;
  onReview: (incident: Incident) => void;
  onRetry: () => void;
}

/** Right column of the expanded camera: what needs review, what the overlays mean, and what the worker reports. */
export function CameraPanels({ state, detection, onReview, onRetry }: CameraPanelsProps) {
  const now = useNow();
  const incident = state.phase === "ready" ? state.items.find((i) => i.status === "new") : undefined;

  return (
    <div className="space-y-5">
      {incident ? (
        <section className="relative rounded-[10px] border border-ui-danger-line bg-ui-panel px-[19px] pb-[19px] pt-5 dark:border-[#63404a]" data-testid="camera-needs-review">
          <span className="absolute -left-px top-3 h-[55px] w-[3px] rounded-full bg-ui-danger" />
          <p className="text-[11px] font-semibold text-ui-danger">NEEDS REVIEW</p>
          <h2 className="mt-4 text-[19px] font-semibold leading-6">{eventLabel(incident.event_type)}</h2>
          <p className="mt-2 text-xs text-ui-muted">
            {incident.event_type === "sos" ? `${incident.raised_by_label ?? "A team device"} asked for help.` : incident.event_type === "monitoring_stopped" ? (incident.message ?? "Pictures from this camera stopped arriving.") : incident.event_type === "drill" ? "A test of the whole chain. Nobody was really there." : "A person may have entered a restricted area."}
          </p>
          <dl className="mt-4 grid grid-cols-[113px_1fr] gap-y-[17px] border-t border-ui-line pt-5 text-xs leading-4">
            <dt className="text-ui-muted">Incident</dt>
            <dd className="font-medium">{shortId(incident.id)}</dd>
            <dt className="text-ui-muted">Detected at</dt>
            <dd className="font-medium tabular-nums">
              {clockPKT(incident.occurred_at)}
              {now && ` · ${agoText(incident.occurred_at, now)}`}
            </dd>
            <dt className="text-ui-muted">Camera</dt>
            <dd className="font-medium">{[cameraName(incident.camera_id), cameraCode(incident.camera_id)].filter(Boolean).join(" · ")}</dd>
            {incident.zone_id && (
              <>
                <dt className="text-ui-muted">Restricted zone</dt>
                <dd className="font-medium">{zoneName(incident.zone_id)}</dd>
              </>
            )}
          </dl>
          <button
            type="button"
            onClick={() => onReview(incident)}
            className="relative mt-7 flex h-11 w-full items-center justify-center rounded-md bg-ui-solid text-[13px] font-semibold text-ui-on-solid transition-[filter] hover:brightness-110"
          >
            Open incident <ArrowRight size={16} className="absolute right-4" />
          </button>
        </section>
      ) : (
        <section className={panel}>
          {state.phase === "ready" ? (
            <>
              {/* "All clear" only while someone is looking: no alerts from a camera that nobody watches means nothing. */}
              <p className={`text-[11px] font-semibold ${detection.active ? "text-ui-ok" : "text-ui-warn"}`} data-testid="camera-verdict">{detection.active ? "ALL CLEAR" : "NOT BEING WATCHED"}</p>
              <h2 className="mt-4 text-[19px] font-semibold leading-6">Nothing to review</h2>
              <p className="mt-2 text-xs leading-[18px] text-ui-muted">
                {detection.active ? "There are no new incidents from this camera." : "There are no new incidents, but this camera isn’t being analysed right now. Something could be missed."}
              </p>
            </>
          ) : (
            <IncidentsStateMessage compact state={state} onRetry={onRetry} />
          )}
        </section>
      )}

      <OverlayKey zones />

      <section className={panel} data-testid="detection-status">
        <h2 className="text-[15px] font-semibold">Detection status</h2>
        <p className={`mt-4 flex items-center gap-1.5 text-xs font-medium ${detection.active ? "text-ui-ok" : "text-ui-warn"}`}>
          <span className="size-2 rounded-full bg-current" />
          {detection.active ? "Person detection active" : "Person detection inactive"}
        </p>
        {detection.active ? (
          <>
            <p className="mt-3.5 break-words text-xs font-medium">
              {detection.zones.length ? detection.zones.map((z) => `${z.name || zoneName(z.id)} · Restricted access`).join(", ") : "No restricted zone set"}
            </p>
            <p className="mt-[11px] text-xs text-ui-muted">{detection.zones.length ? "Rule: alert on entry" : "Alerts need at least one active zone"}</p>
            <p className="mt-3 text-xs text-ui-muted">
              {detection.people === 0 ? "No one in view" : `${detection.people} ${detection.people === 1 ? "person" : "people"} in view`}
            </p>
          </>
        ) : (
          <p className="mt-3 text-xs leading-4 text-ui-muted">This camera isn’t being analysed right now, so it can’t raise alerts.</p>
        )}
      </section>

      <div className="px-3.5 text-xs text-ui-muted">
        {detection.active && <p className="mb-2.5">Live footage · not incident playback</p>}
        <p className="text-[11px] text-ui-dim">Open the incident to review captured evidence.</p>
      </div>
    </div>
  );
}

/** Right column for a view that plays prerecorded footage: no incidents and no detection status, because it has neither. */
export function RecordedPanels() {
  return (
    <div className="space-y-5">
      <section className={panel} data-testid="recorded-note">
        <p className="text-[11px] font-semibold text-ui-muted">RECORDED FOOTAGE</p>
        <h2 className="mt-4 text-[19px] font-semibold leading-6">Not monitored</h2>
        <p className="mt-2 text-xs leading-[18px] text-ui-muted">This view plays saved footage. It isn’t live and never raises incidents.</p>
      </section>
      <OverlayKey />
    </div>
  );
}

function OverlayKey({ zones = false }: { zones?: boolean }) {
  return (
      <section className={panel}>
        <h2 className="text-[15px] font-semibold">What you’re seeing</h2>
        <ul className="mt-5 space-y-6 text-xs">
          <li className="flex gap-[13px]">
            <span className="h-[26px] w-5 shrink-0 rounded-[2px] border-2 border-ui-accent" />
            <span>
              <span className="block font-medium leading-4">Person detection</span>
              <span className="mt-1 block text-[11px] text-ui-muted">Confidence shown above each box</span>
            </span>
          </li>
          {zones && (
            <li className="flex gap-[13px]">
            <span className="h-[26px] w-5 shrink-0 rounded-[2px] border border-dashed border-ui-danger bg-ui-danger-bg" />
            <span>
              <span className="block font-medium leading-4">Restricted zone</span>
              <span className="mt-1 block text-[11px] text-ui-muted">Red boundary = active restricted zone</span>
            </span>
          </li>
          )}
        </ul>
        <p className="mt-6 text-[11px] text-ui-dim">Overlays are visible only to operators.</p>
      </section>
  );
}

/** Timeline of this camera's incidents, placed by time. Dots open the incident. */
export function CameraActivity({ state, onReview }: Pick<CameraPanelsProps, "state" | "onReview">) {
  const [minutes, setMinutes] = useState(15);
  const now = useNow();
  const span = minutes * 60_000;

  const points = useMemo(() => {
    if (!now || state.phase !== "ready") return [];
    const found = state.items
      .map((incident) => ({ incident, at: Math.min(1, 1 - (now - Date.parse(incident.occurred_at)) / span) }))
      .filter((p) => p.at >= 0)
      .reverse();
    // Label a point only where its text fits; the others keep their dot and accessible name.
    const labelled = new Set<string>();
    let last = -Infinity;
    for (const p of found) {
      if (p.at <= 0.72 && p.at - last >= 0.26) {
        labelled.add(p.incident.id);
        last = p.at;
      }
    }
    return found.map((p) => ({ ...p, labelled: labelled.has(p.incident.id) }));
  }, [now, state, span]);

  return (
    <section className={`${panel} mt-6 pb-3`} data-testid="camera-activity">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">Activity on this camera</h2>
        <Select label="Time range" value={String(minutes)} onChange={(v) => setMinutes(Number(v))} onCard className="w-[170px]">
          {WINDOWS.map((w) => (
            <option key={w.minutes} value={w.minutes}>
              {w.label}
            </option>
          ))}
        </Select>
      </div>
      <div className="relative mx-2 mt-7 h-20">
        <span className="absolute inset-x-0 top-[5px] h-px bg-ui-line" />
        {points.map(({ incident, at, labelled }) => {
          const isNew = incident.status === "new";
          const what = isNew ? "needs review" : "acknowledged";
          return (
            <div key={incident.id} className="absolute top-0 z-10" style={{ left: `${at * 100}%` }}>
              <button
                type="button"
                onClick={() => onReview(incident)}
                title={`${clockPKT(incident.occurred_at)} · ${what}`}
                aria-label={`Open incident at ${clockPKT(incident.occurred_at)}, ${what}`}
                className={`absolute -left-[5px] top-0 size-[11px] rounded-full transition-transform after:absolute after:-inset-2 hover:scale-125 ${isNew ? "bg-ui-danger" : "bg-ui-muted"}`}
              />
              {labelled && (
                <span className="absolute -left-2 top-[23px] w-40 text-xs font-medium tabular-nums max-sm:w-20">
                  {clockPKT(incident.occurred_at)}
                  <span className={`mt-2 block text-[11px] font-normal ${isNew ? "text-ui-danger" : "text-ui-muted"}`}>
                    <span className="max-sm:hidden">{incident.event_type === "restricted_zone_entry" ? "Zone entry" : eventLabel(incident.event_type)} · </span>
                    {what}
                  </span>
                </span>
              )}
            </div>
          );
        })}
        <span className="absolute -right-[5px] top-0 size-[11px] rounded-full bg-ui-ok" />
        <span className="absolute right-0 top-[23px] text-right text-xs font-medium tabular-nums">
          {now ? clockPKT(now) : ""}
          <span className="mt-2 block text-[11px] font-normal text-ui-ok">Now</span>
        </span>
        {state.phase === "ready" && points.length === 0 && <p className="absolute left-0 top-[23px] text-xs text-ui-muted">No zone entries in this period</p>}
      </div>
    </section>
  );
}
