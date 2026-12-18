"use client";

import { useState } from "react";
import { ChevronDown, ListFilter, X } from "lucide-react";
import Dialog, { CloseButton } from "../console/Dialog";
import { quietButton, solidButton } from "../StatePanel";
import { cameraName, zoneName } from "@/lib/cameras";
import { dayFromInput, dayToInput, type Period } from "@/lib/insights";

export const card = "rounded-xl border border-ui-line bg-ui-panel";
export const cardTitle = "text-[17px] font-semibold leading-[22px]";

export interface Choice<K extends string> {
  key: K;
  label: string;
}

/** Segmented control: one button per choice, the chosen one marked (aria-pressed). */
export function Segmented<K extends string>({ label, choices, value, onChange, className = "" }: { label: string; choices: Choice<K>[]; value: K; onChange: (k: K) => void; className?: string }) {
  return (
    <div role="group" aria-label={label} className={`flex h-11 gap-1 rounded-lg bg-ui-control p-1 ${className}`}>
      {choices.map((c) => (
        <button
          key={c.key}
          type="button"
          aria-pressed={c.key === value}
          onClick={() => onChange(c.key)}
          className={`rounded-md px-3.5 text-[13px] transition-colors ${c.key === value ? "bg-ui-active font-medium text-ui-accent" : "text-ui-muted hover:bg-ui-control-hover hover:text-ui-text"}`}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}

/** The phone form of a segmented control. */
export function SelectBox<K extends string>({ label, choices, value, onChange, className = "" }: { label: string; choices: Choice<K>[]; value: K; onChange: (k: K) => void; className?: string }) {
  return (
    <label className={`relative block ${className}`}>
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as K)} className="h-11 w-full cursor-pointer appearance-none rounded-lg border border-ui-line bg-ui-control pl-3 pr-10 text-[13px] font-medium">
        {choices.map((c) => (
          <option key={c.key} value={c.key}>
            {c.label}
          </option>
        ))}
      </select>
      <ChevronDown size={18} strokeWidth={1.7} className="pointer-events-none absolute right-3 top-3 text-ui-muted" />
    </label>
  );
}

export interface ScopeFilters {
  camera?: string;
  zone?: string;
}

/** Filter chips under the page title: one per active filter, and Clear. */
export function FilterChips({ filters, onChange }: { filters: ScopeFilters; onChange: (f: ScopeFilters) => void }) {
  const chips = [
    filters.camera && { label: cameraName(filters.camera), clear: () => onChange({ ...filters, camera: undefined }) },
    filters.zone && { label: zoneName(filters.zone), clear: () => onChange({ ...filters, zone: undefined }) },
  ].filter((c) => !!c);
  if (!chips.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips.map((c) => (
        <button
          key={c.label}
          type="button"
          onClick={c.clear}
          aria-label={`Remove filter ${c.label}`}
          className="inline-flex h-8 items-center gap-2 rounded-md bg-ui-active px-3 text-[13px] text-ui-accent transition-colors hover:bg-ui-control-hover max-md:h-11"
        >
          {c.label} <X size={13} />
        </button>
      ))}
      <button type="button" onClick={() => onChange({})} className="h-8 rounded-md px-3 text-[13px] text-ui-muted transition-colors hover:bg-ui-control hover:text-ui-text max-md:h-11">
        Clear
      </button>
    </div>
  );
}

export function FilterButton({ onClick, count, className = "" }: { onClick: () => void; count: number; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-haspopup="dialog" className={`inline-flex h-11 items-center gap-2.5 rounded-lg bg-ui-control px-4 text-[13px] font-medium transition-colors hover:bg-ui-control-hover ${className}`}>
      <ListFilter size={18} strokeWidth={1.7} /> Filter{count > 0 && <span className="text-ui-accent">· {count}</span>}
    </button>
  );
}

const option = (on: boolean) =>
  `flex h-11 items-center justify-center rounded-md px-3 text-center text-[13px] transition-colors ${on ? "bg-ui-active font-medium text-ui-accent ring-1 ring-ui-accent" : "bg-ui-control hover:bg-ui-control-hover"}`;

/** Camera and zone filter. Choices apply when the operator presses Show. */
export function ScopeFilterDialog({ open, onClose, filters, onApply, cameras, zones }: { open: boolean; onClose: () => void; filters: ScopeFilters; onApply: (f: ScopeFilters) => void; cameras: string[]; zones: string[] }) {
  return (
    <Dialog open={open} onClose={onClose} label="Filter" className="w-[420px]">
      <ScopeFilterBody key={String(open)} onClose={onClose} filters={filters} onApply={onApply} cameras={cameras} zones={zones} />
    </Dialog>
  );
}

function ScopeFilterBody({ onClose, filters, onApply, cameras, zones }: { onClose: () => void; filters: ScopeFilters; onApply: (f: ScopeFilters) => void; cameras: string[]; zones: string[] }) {
  const [draft, setDraft] = useState(filters);
  const group = (title: string, all: string, values: string[], current: string | undefined, set: (v: string | undefined) => void, name: (v: string) => string) => (
    <fieldset className="mt-5">
      <legend className="text-[13px] font-semibold">{title}</legend>
      <div className="mt-2.5 grid grid-cols-2 gap-2">
        <button type="button" aria-pressed={!current} onClick={() => set(undefined)} className={option(!current)}>
          {all}
        </button>
        {values.map((v) => (
          <button key={v} type="button" aria-pressed={current === v} onClick={() => set(v)} className={option(current === v)}>
            <span className="truncate">{name(v)}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
  return (
    <div className="relative p-5">
      <CloseButton onClick={onClose} />
      <h2 className="pr-14 text-[21px] font-semibold leading-[30px]">Filter</h2>
      {group("Camera", "All cameras", cameras, draft.camera, (camera) => setDraft({ ...draft, camera }), cameraName)}
      {group("Zone", "All zones", zones, draft.zone, (zone) => setDraft({ ...draft, zone }), zoneName)}
      {!zones.length && <p className="mt-2 text-xs text-ui-muted">Zones appear here once they have incidents in this period.</p>}
      <div className="mt-7 flex justify-end gap-2.5">
        <button type="button" onClick={() => setDraft({})} className={quietButton}>
          Clear
        </button>
        <button
          type="button"
          data-autofocus
          onClick={() => {
            onApply(draft);
            onClose();
          }}
          className={solidButton}
        >
          Show
        </button>
      </div>
    </div>
  );
}

/** Pick a first and last day (PKT). At most `maxDays` long, ending today at the latest. */
export function CustomRangeDialog({ open, onClose, period, today, maxDays, onApply }: { open: boolean; onClose: () => void; period: Period; today: number; maxDays: number; onApply: (p: Period) => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Custom range" className="w-[420px]">
      <CustomRangeBody key={String(open)} onClose={onClose} period={period} today={today} maxDays={maxDays} onApply={onApply} />
    </Dialog>
  );
}

function CustomRangeBody({ onClose, period, today, maxDays, onApply }: { onClose: () => void; period: Period; today: number; maxDays: number; onApply: (p: Period) => void }) {
  const [from, setFrom] = useState(dayToInput(period.first));
  const [to, setTo] = useState(dayToInput(period.last));
  const first = dayFromInput(from);
  const last = dayFromInput(to);
  const error =
    first === null || last === null
      ? "Choose both dates."
      : first > last
        ? "The start date must be on or before the end date."
        : last > today
          ? "The end date can’t be in the future."
          : last - first + 1 > maxDays
            ? `Choose up to ${maxDays} days.`
            : null;
  const input = "mt-2 h-11 w-full rounded-md border border-ui-line bg-ui-control px-3 text-[13px] [color-scheme:inherit]";
  return (
    <form
      className="relative p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (error || first === null || last === null) return;
        onApply({ first, last });
        onClose();
      }}
    >
      <CloseButton onClick={onClose} />
      <h2 className="pr-14 text-[21px] font-semibold leading-[30px]">Custom range</h2>
      <p className="mt-1 text-xs text-ui-muted">Whole days in UTC+05:00, up to {maxDays} days.</p>
      <div className="mt-5 grid grid-cols-2 gap-3">
        <label className="text-[13px] font-medium">
          From
          <input type="date" value={from} max={dayToInput(today)} onChange={(e) => setFrom(e.target.value)} className={input} data-autofocus />
        </label>
        <label className="text-[13px] font-medium">
          To
          <input type="date" value={to} max={dayToInput(today)} onChange={(e) => setTo(e.target.value)} className={input} />
        </label>
      </div>
      <p className="mt-3 min-h-4 text-xs text-ui-danger-text" role="alert">
        {error && from && to ? error : ""}
      </p>
      <div className="mt-4 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={quietButton}>
          Cancel
        </button>
        <button type="submit" disabled={!!error} className={solidButton}>
          Apply
        </button>
      </div>
    </form>
  );
}
