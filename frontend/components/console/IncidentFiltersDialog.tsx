"use client";

import Dialog, { CloseButton } from "./Dialog";
import { isShortcut } from "@/lib/shortcuts";
import { cameraName } from "@/lib/cameras";
import { EVENT_TYPES, eventLabel } from "@/lib/incidents";
import { dayPKT, pktDays, useNow } from "@/lib/time";
import type { EventType, IncidentStatus } from "@/types/incident";

export interface IncidentFilters {
  camera?: string;
  type?: EventType;
  status?: IncidentStatus;
  date?: { label: string; from: string; to: string };
}

/** Today, yesterday and the last 7 days, as PKT days. `key` is the shortcut in the filter dialog. */
export function dateOptions(now: number) {
  const day = (offset: number) => dayPKT(now + offset * 86_400_000);
  return [
    { key: "D", label: `Today, ${day(0)}`, ...pktDays(now, 0, 0) },
    { key: "Y", label: `Yesterday, ${day(-1)}`, ...pktDays(now, -1, -1) },
    { key: "R", label: "Last 7 days", ...pktDays(now, -6, 0) },
  ];
}

interface Props {
  open: boolean;
  onClose: () => void;
  filters: IncidentFilters;
  onChange: (filters: IncidentFilters) => void;
  /** IDs of the cameras seen in incidents so far. */
  cameras: string[];
  resultText: string;
}

export default function IncidentFiltersDialog({ open, onClose, filters, onChange, cameras, resultText }: Props) {
  const now = useNow();
  const dates = dateOptions(now ?? 0);
  const cameraOptions = [undefined, ...cameras];

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!isShortcut(e)) return;
    const key = e.key.toUpperCase();
    const index = Number(e.key) - 1;
    const date = dates.find((d) => d.key === key);
    if (index >= 0 && index < cameraOptions.length) onChange({ ...filters, camera: cameraOptions[index] });
    else if (date) onChange({ ...filters, date });
    else if (key === "S") onChange({ ...filters, status: "new" });
    else if (key === "A") onChange({ ...filters, status: "acknowledged" });
    else if (key === "C") onChange({});
  };

  return (
    <Dialog open={open} onClose={onClose} label="Filter incidents" className="w-[358px] md:w-[520px]" onKeyDown={onKeyDown}>
      <div className="relative p-5 pb-3.5" data-testid="incident-filters">
        <CloseButton onClick={onClose} />
        <h2 className="pr-14 text-[22px] font-semibold leading-8">Filter incidents</h2>
        <p className="mt-1 pr-14 text-[11px] leading-4 text-ui-muted">
          Results update as you choose filters.
          <span className="hidden md:inline">
            <br />
            Keys: 1–9 camera · D/Y/R date · S new · A acknowledged · C clear
          </span>
        </p>

        <Group legend="Camera" columns="grid-cols-2">
          {cameraOptions.map((camera) => (
            <Choice key={camera ?? ""} name="camera" checked={filters.camera === camera} onChange={() => onChange({ ...filters, camera })}>
              {camera ? cameraName(camera) : "All cameras"}
            </Choice>
          ))}
        </Group>
        <Group legend="Event type" columns="grid-cols-2">
          {[undefined, ...EVENT_TYPES].map((type) => (
            <Choice key={type ?? ""} name="type" checked={filters.type === type} onChange={() => onChange({ ...filters, type })}>
              {type ? eventLabel(type) : "All event types"}
            </Choice>
          ))}
        </Group>
        <Group legend="Date range · UTC+05:00" columns="grid-cols-2">
          <Choice name="date" checked={!filters.date} onChange={() => onChange({ ...filters, date: undefined })}>
            All dates
          </Choice>
          {dates.map((d) => (
            <Choice key={d.key} name="date" checked={filters.date?.label === d.label} onChange={() => onChange({ ...filters, date: d })}>
              {d.label}
            </Choice>
          ))}
        </Group>
        <Group legend="Status" columns="grid-cols-3">
          {([undefined, "new", "acknowledged"] as const).map((status) => (
            <Choice key={status ?? ""} name="status" small checked={filters.status === status} onChange={() => onChange({ ...filters, status })}>
              {status === "new" ? "New" : status ? "Acknowledged" : "All statuses"}
            </Choice>
          ))}
        </Group>

        <div className="mt-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onChange({})}
            className="h-11 min-w-[110px] rounded-md bg-ui-control px-3 text-left text-[13px] font-medium transition-colors hover:bg-ui-control-hover"
          >
            Clear all
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-11 min-w-40 rounded-md bg-ui-solid px-3 text-left text-[13px] font-medium text-ui-on-solid transition-[filter] hover:brightness-110"
          >
            <span aria-live="polite">{resultText}</span>
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function Group({ legend, columns, children }: { legend: string; columns: string; children: React.ReactNode }) {
  return (
    <fieldset className="mt-5">
      <legend className="text-xs font-semibold leading-[18px] text-ui-muted">{legend}</legend>
      <div className={`mt-2.5 grid gap-2 ${columns}`}>{children}</div>
    </fieldset>
  );
}

/** A radio button drawn as a chip: arrow keys move inside the group, like any radio group. */
function Choice({ name, checked, onChange, small, children }: { name: string; checked: boolean; onChange: () => void; small?: boolean; children: React.ReactNode }) {
  return (
    <label className="relative flex min-h-11 cursor-pointer items-center rounded-md bg-ui-control px-2.5 py-1.5 transition-colors md:px-3 hover:bg-ui-control-hover has-checked:shadow-[inset_0_0_0_2px_var(--ui-accent)] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ui-accent">
      <input type="radio" name={name} checked={checked} onChange={onChange} className="sr-only" />
      <span className={`min-w-0 break-words font-medium ${small ? "text-[11px] max-md:tracking-tight" : "text-xs"}`}>{children}</span>
    </label>
  );
}
