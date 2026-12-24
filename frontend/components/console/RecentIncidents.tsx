"use client";

import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import IncidentsStateMessage from "../IncidentsStateMessage";
import { IncidentStatusBadge } from "../IncidentBadges";
import { IdentityBadge } from "../people/IdentityBadge";
import StatePanel from "../StatePanel";
import { useConsoleData } from "./ConsoleData";
import { cameraName, zoneName } from "@/lib/cameras";
import { useIdentities } from "@/lib/people";
import type { IncidentsState } from "@/lib/useIncidents";
import { entriesLabel, eventLabel } from "@/lib/incidents";
import { agoText, clockPKT, dayPKT, useNow } from "@/lib/time";
import type { Incident } from "@/types/incident";
import type { IncidentIdentity } from "@/types/people";

const NONE: Incident[] = [];

interface Props {
  state: IncidentsState;
  onReview: (incident: Incident) => void;
  onRetry: () => void;
}

export default function RecentIncidents({ state, onReview, onRetry }: Props) {
  const now = useNow();
  const identities = useIdentities(state.phase === "ready" ? state.items : NONE);
  return (
    <section aria-label="Recent incidents" className="flex min-h-[340px] flex-col rounded-xl border border-ui-line bg-ui-side px-[15px] pb-[17px] pt-5">
      <div className="px-1">
        <h2 className="text-[17px] font-semibold leading-[21px]">Recent incidents</h2>
        <p className="mt-[7px] text-xs leading-4 text-ui-muted">Latest · all cameras</p>
      </div>
      <NewIncidentsBanner />

      <div className="mt-4 flex flex-1 flex-col" data-testid="recent-activity">
        {state.phase !== "ready" ? (
          <div className="flex flex-1 items-center justify-center">
            <IncidentsStateMessage compact state={state} onRetry={onRetry} />
          </div>
        ) : state.items.length === 0 ? (
          <div className="flex flex-1 items-center justify-center">
            <StatePanel compact icon={<Check size={22} strokeWidth={1.4} />} title="No incidents yet" body="New events will appear here when your cameras detect activity." testId="incidents-empty" />
          </div>
        ) : (
          <ul className="grid gap-x-4 md:max-xl:grid-cols-2">
            {state.items.map((inc, index) => (
              <Row key={inc.id} incident={inc} identity={identities[inc.id]} first={index === 0} now={now} onReview={onReview} />
            ))}
          </ul>
        )}
      </div>

      <Link href="/incidents" className="relative mt-5 flex h-11 items-center justify-center rounded-md bg-ui-control text-[13px] font-medium transition-colors hover:bg-ui-control-hover">
        View all incidents <ArrowRight size={16} strokeWidth={1.7} className="absolute right-6 text-ui-muted" />
      </Link>
    </section>
  );
}

/** Incidents nobody has acknowledged. */
function NewIncidentsBanner() {
  const { newCount, unhandled } = useConsoleData();
  const hasNew = !!newCount && newCount !== "0";
  // While the number is unknown the list below explains why (loading, signed out, error).
  if (newCount === null && unhandled.state.phase !== "loading") return null;
  return (
    <div
      data-testid="kpi-new-incidents"
      className={`mt-[19px] flex h-[42px] items-center gap-[9px] rounded-md px-3 text-xs font-semibold ${hasNew ? "bg-ui-danger-bg text-ui-danger-text" : "bg-ui-panel text-ui-muted"}`}
    >
      <span className={`size-1.5 shrink-0 rounded-full ${hasNew ? "bg-ui-danger" : "bg-ui-dim"}`} />
      {hasNew ? `${newCount} new ${newCount === "1" ? "incident" : "incidents"}` : newCount === null ? "Loading…" : "No new incidents"}
      {hasNew && <span className="ml-auto text-xs font-normal">Review below</span>}
    </div>
  );
}

function Row({ incident: inc, identity, first, now, onReview }: { incident: Incident; identity: IncidentIdentity | undefined; first: boolean; now: number | null; onReview: Props["onReview"] }) {
  const isNew = inc.status === "new";
  const older = now !== null && now - Date.parse(inc.occurred_at) >= 86_400_000;
  return (
    <li
      data-testid="recent-incident"
      className={`relative mb-1.5 rounded-md pb-3 px-[13px] pt-[7px] after:absolute after:inset-x-[13px] after:bottom-0 after:h-px after:bg-ui-line last:mb-0 last:after:hidden ${isNew && first ? "bg-ui-fresh" : ""}`}
    >
      {isNew && <span className="absolute bottom-2 left-0 top-[7px] w-0.5 rounded-full bg-ui-danger" />}
      <div className="flex items-start justify-between gap-2">
        <p className="text-[13px] font-medium leading-4">{eventLabel(inc.event_type)}</p>
        <IncidentStatusBadge status={inc.status} className="-mt-1" />
      </div>
      <p className="mt-1.5 truncate text-xs leading-4 text-ui-muted">
        {[entriesLabel(inc), cameraName(inc.camera_id), zoneName(inc.zone_id)].filter(Boolean).join(" · ")}
      </p>
      <p className="mt-1.5 text-xs font-medium leading-4 tabular-nums">
        {older && `${dayPKT(inc.occurred_at)} · `}
        {clockPKT(inc.occurred_at)}
        <span className="font-normal text-ui-muted"> {now && "· "}{now ? agoText(inc.occurred_at, now) : ""}</span>
      </p>
      {identity && <IdentityBadge identity={identity} className="mt-2" />}
      <button
        type="button"
        onClick={() => onReview(inc)}
        aria-label={`Open incident, ${cameraName(inc.camera_id)}, ${clockPKT(inc.occurred_at)}`}
        className="group relative mt-2.5 flex w-fit items-center gap-2 text-xs font-medium leading-4 text-ui-accent after:absolute after:-inset-x-2 after:-inset-y-2.5"
      >
        Open incident <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />
      </button>
    </li>
  );
}
