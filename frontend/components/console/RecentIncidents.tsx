"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import EvidenceThumb from "../EvidenceThumb";
import IncidentsStateMessage from "../IncidentsStateMessage";
import { useConsoleData } from "./ConsoleData";
import type { IncidentsState } from "@/lib/useIncidents";
import { eventLabel, snapshotUri } from "@/lib/incidents";
import { agoText, clockPKT, dayPKT, useNow } from "@/lib/time";
import type { Incident } from "@/types/incident";

interface Props {
  state: IncidentsState;
  onReview: (incident: Incident) => void;
  onRetry: () => void;
}

export default function RecentIncidents({ state, onReview, onRetry }: Props) {
  const now = useNow();
  return (
    <section aria-label="Recent incidents" className="flex min-h-[340px] flex-col rounded-xl border border-ui-line bg-ui-side p-4">
      <div className="px-1 pt-1">
        <h2 className="text-[17px] font-semibold leading-[21px]">Recent incidents</h2>
        <p className="mt-[7px] text-[11px] text-ui-muted">Latest · all cameras · PKT{state.phase === "ready" && ` · updated ${clockPKT(state.loadedAt)}`}</p>
      </div>
      <NewIncidentsBanner />

      <div className="mt-4 flex flex-1 flex-col" data-testid="recent-activity">
        {state.phase !== "ready" ? (
          <div className="flex flex-1 items-center justify-center">
            <IncidentsStateMessage state={state} onRetry={onRetry} />
          </div>
        ) : state.items.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6 text-center" data-testid="incidents-empty">
            <p className="text-[13px] text-ui-muted">No incidents recorded yet</p>
          </div>
        ) : (
          <ul className="grid gap-x-4 md:max-xl:grid-cols-2">
            {state.items.map((inc, index) => (
              <Row key={inc.id} incident={inc} first={index === 0} now={now} onReview={onReview} />
            ))}
          </ul>
        )}
      </div>

      <Link
        href="/incidents"
        className="relative mt-5 flex h-[39px] items-center justify-center rounded-md bg-ui-control text-xs font-medium transition-colors hover:bg-ui-control-hover max-sm:h-11"
      >
        View all incidents <ArrowRight size={16} strokeWidth={1.7} className="absolute right-6 text-ui-muted" />
      </Link>
    </section>
  );
}

/** Incidents nobody has acknowledged, from GET /v1/incidents?status=new. */
function NewIncidentsBanner() {
  const { newCount, unhandled } = useConsoleData();
  const hasNew = !!newCount && newCount !== "0";
  let text = hasNew ? `${newCount} new ${newCount === "1" ? "incident" : "incidents"}` : "No new incidents";
  if (newCount === null) {
    const { phase } = unhandled.state;
    text = phase === "loading" ? "Loading new incidents…" : phase === "signed-out" ? "Sign in to see new incidents" : "New incidents unavailable";
  }
  return (
    <div
      data-testid="kpi-new-incidents"
      className={`mt-[19px] flex min-h-[42px] items-center gap-[9px] rounded-md px-3 text-xs font-semibold ${hasNew ? "bg-ui-danger-bg text-ui-danger-text" : "bg-ui-panel text-ui-muted"}`}
    >
      <span className={`size-1.5 shrink-0 rounded-full ${hasNew ? "bg-ui-danger" : "bg-ui-dim"}`} />
      {text}
      {hasNew && <span className="ml-auto text-[10px] font-normal">Not yet acknowledged</span>}
    </div>
  );
}

function Row({ incident: inc, first, now, onReview }: { incident: Incident; first: boolean; now: number | null; onReview: Props["onReview"] }) {
  const isNew = inc.status === "new";
  const uri = snapshotUri(inc);
  const older = now !== null && now - Date.parse(inc.occurred_at) >= 86_400_000;
  return (
    <li
      data-testid="recent-incident"
      className={`relative mb-2 min-h-[109px] rounded-md px-[13px] pb-3 pt-[7px] after:absolute after:inset-x-[13px] after:bottom-0 after:h-px after:bg-ui-line last:mb-0 last:after:hidden ${isNew && first ? "bg-ui-fresh" : ""}`}
    >
      {isNew && <span className="absolute bottom-2 left-0 top-[7px] w-0.5 rounded-full bg-ui-danger" />}
      <div className="flex items-start justify-between gap-2">
        <p className="text-[13px] font-medium leading-4">{eventLabel(inc.event_type)}</p>
        {isNew && <span className="-mt-0.5 rounded bg-ui-danger-bg px-[21px] py-1 text-[10px] font-semibold leading-[11px] text-ui-danger">NEW</span>}
      </div>
      <div className="mt-2 flex gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[11px] leading-[13px] text-ui-muted">
            {inc.camera_id} · {inc.zone_id}
          </p>
          <p className="mt-2 text-[11px] font-medium leading-[13px] tabular-nums">
            {older && `${dayPKT(inc.occurred_at)} · `}
            {clockPKT(inc.occurred_at)}
            <span className={`ml-2 text-[10px] font-normal ${isNew ? "text-ui-muted" : "text-ui-ok"}`}>
              · {isNew ? (now ? agoText(inc.occurred_at, now) : "") : "Acknowledged"}
            </span>
          </p>
          <button
            type="button"
            onClick={() => onReview(inc)}
            className="group relative mt-[13px] flex items-center gap-2.5 text-[11px] font-medium leading-4 text-ui-accent after:absolute after:-inset-x-2 after:-inset-y-2.5"
          >
            Open incident <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />
          </button>
        </div>
        {uri && <EvidenceThumb uri={uri} className="h-12 w-[67px]" />}
      </div>
    </li>
  );
}
