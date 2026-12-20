"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, ListFilter, Search, X } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import IncidentsStateMessage from "@/components/IncidentsStateMessage";
import { IncidentStatusBadge } from "@/components/IncidentBadges";
import StatePanel, { quietButton, solidButton } from "@/components/StatePanel";
import { useConsoleData } from "@/components/console/ConsoleData";
import IncidentFiltersDialog, { type IncidentFilters, dateOptions } from "@/components/console/IncidentFiltersDialog";
import IncidentReviewDialog from "@/components/console/IncidentReviewDialog";
import { getIncident, toApiError } from "@/lib/api";
import { cameraCode, cameraName, zoneName } from "@/lib/cameras";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { entriesLabel, EVENT_TYPES, eventLabel, matchesSearch, shortId } from "@/lib/incidents";
import { usePageShortcuts } from "@/lib/shortcuts";
import { clockPKT, dayPKT, useNow } from "@/lib/time";
import { useIncidents } from "@/lib/useIncidents";
import type { EventType, Incident, IncidentStatus } from "@/types/incident";

const PAGE_SIZE = 25;

export default function IncidentsPage() {
  const [filters, setFilters] = useState<IncidentFilters>({});
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<"filters" | null>(null);
  const [reviewing, setReviewing] = useState<Incident | null>(null);
  const [cameras, setCameras] = useState<string[]>(PREVIEW_CAMERA_ID ? [PREVIEW_CAMERA_ID] : []);
  const { unhandled, newCount, openHelp } = useConsoleData();
  const search = useRef<HTMLInputElement>(null);
  const now = useNow();
  const { state, reload, loadMore, loadingMore, applyUpdate } = useIncidents({
    limit: PAGE_SIZE,
    status: filters.status,
    cameraId: filters.camera,
    occurredFrom: filters.date?.from,
    occurredTo: filters.date?.to,
  });

  // A notification opens /incidents?incident=<id>: show that incident, even when it is not in the list below.
  const { state: auth, getToken } = useAuth();
  const signedIn = auth.status === "signed-in";
  const [linkError, setLinkError] = useState("");
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("incident");
    if (!signedIn || !id) return;
    let current = true;
    (async () => {
      try {
        const incident = await getIncident(await getToken(), id);
        if (current) setReviewing(incident);
      } catch (e) {
        if (current) setLinkError(`The incident from the notification couldn’t be opened. ${toApiError(e).message}`);
      }
      if (current) window.history.replaceState(null, "", "/incidents"); // a reload must not open it again
    })();
    return () => {
      current = false;
    };
  }, [signedIn, getToken]);

  const loaded = state.phase === "ready" ? state.items : [];
  const items = loaded.filter((i) => matchesSearch(i, query) && (!filters.type || i.event_type === filters.type));
  // Remember every camera seen, so the filter keeps its options once the list is narrowed to one camera.
  const unseen = [...new Set(loaded.map((i) => i.camera_id))].filter((c) => !cameras.includes(c));
  if (unseen.length) setCameras([...cameras, ...unseen].sort());

  const chips = [
    filters.camera && { label: cameraName(filters.camera), clear: () => setFilters({ ...filters, camera: undefined }) },
    filters.type && { label: eventLabel(filters.type), clear: () => setFilters({ ...filters, type: undefined }) },
    filters.date && { label: filters.date.label, clear: () => setFilters({ ...filters, date: undefined }) },
    filters.status && { label: filters.status === "new" ? "New" : "Acknowledged", clear: () => setFilters({ ...filters, status: undefined }) },
    query && { label: `“${query}”`, clear: () => setQuery("") },
  ].filter((c) => !!c);
  const clearAll = () => {
    setFilters({});
    setQuery("");
  };

  usePageShortcuts((e) => {
    const key = e.key.toLowerCase();
    const rows = [...document.querySelectorAll<HTMLElement>("[data-review-row]")].filter((r) => r.offsetParent);
    const focused = rows.indexOf(document.activeElement as HTMLElement);
    if (key === "/") search.current?.focus();
    else if (key === "f") setDialog("filters");
    else if (key === "c") clearAll();
    else if (key === "r" && focused >= 0) setReviewing(items[focused]);
    else if (key === "enter" && document.activeElement === document.body && items[0]) setReviewing(items[0]);
    else if (/^[1-8]$/.test(key) && items[Number(key) - 1]) setReviewing(items[Number(key) - 1]);
    else if ((key === "arrowdown" || key === "arrowup") && rows.length && (focused >= 0 || document.activeElement === document.body)) {
      rows[Math.max(0, Math.min(rows.length - 1, focused + (key === "arrowdown" ? 1 : -1)))].focus();
    } else return;
    e.preventDefault();
  });

  const onUpdated = (incident: Incident) => {
    setReviewing(incident);
    applyUpdate(incident);
    unhandled.applyUpdate(incident);
  };

  const count = `${items.length}${state.phase === "ready" && state.nextCursor ? "+" : ""}`;
  // The console keeps counting new incidents while this list stands still.
  const newest = unhandled.state.phase === "ready" ? unhandled.state.items[0] : undefined;
  const outdated = state.phase === "ready" && !!newest && !filters.camera && !filters.date && filters.status !== "acknowledged" && !state.items.some((i) => Date.parse(i.occurred_at) >= Date.parse(newest.occurred_at));
  const dates = dateOptions(now ?? 0);
  const dateKey = dates.find((d) => d.label === filters.date?.label)?.key ?? "";

  return (
    <div className="flex min-h-full flex-col p-4 pb-6 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 sm:mt-1">
        <div>
          <h1 className="text-[26px] font-semibold leading-[34px] sm:text-[28px]">Incidents</h1>
          <p className="mt-1.5 text-sm leading-[17px] text-ui-muted">
            <span className="sm:hidden">Find the signal. Review what matters.</span>
            <span className="max-sm:hidden">Find events across your site and keep every response accounted for.</span>
          </p>
        </div>
        <div className="flex flex-col items-end gap-3 max-md:w-full md:min-h-[104px]">
          <button type="button" onClick={openHelp} className="hidden h-11 w-[174px] items-center gap-2 rounded-md bg-ui-panel px-3.5 text-[13px] font-medium transition-colors hover:bg-ui-control md:flex">
            <span aria-hidden>?</span> Help &amp; shortcuts
          </button>
          {newCount && newCount !== "0" && (
            <p className="flex h-9 w-full items-center gap-1.5 rounded-md bg-ui-danger-bg px-[15px] text-[13px] font-medium text-ui-danger md:w-[310px]" data-testid="new-incidents-strip">
              <span className="mr-1.5 font-semibold">{newCount}</span> new {newCount === "1" ? "incident needs" : "incidents need"} review
            </p>
          )}
        </div>
      </div>

      {linkError && (
        <p className="mt-4 rounded-md bg-ui-danger-bg px-3.5 py-2.5 text-xs text-ui-danger-text" role="alert">
          {linkError}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-x-[29px] gap-y-2 md:-mt-2">
        <button
          type="button"
          onClick={clearAll}
          aria-pressed={!chips.length}
          className={`flex h-11 w-[132px] items-center rounded-md px-3.5 text-[13px] font-semibold transition-colors md:w-[169px] ${chips.length ? "bg-ui-panel text-ui-muted hover:bg-ui-control" : "bg-ui-active text-ui-accent"}`}
        >
          All incidents
        </button>
        <p className="text-xs text-ui-muted max-md:order-last max-md:w-full">
          {outdated ? "New incidents are available" : state.phase === "ready" ? "Live updates paused while you review" : "Updates are paused"}
          <button type="button" onClick={() => void reload()} className="relative ml-2.5 font-medium text-ui-accent underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3 hover:underline">
            Refresh
          </button>
        </p>
        <p className="ml-auto text-xs text-ui-muted">Newest first</p>
      </div>

      <div className="mt-4 flex gap-3 md:mt-[22px]" role="search">
        <label className="relative min-w-0 flex-1 xl:max-w-[390px]">
          <span className="sr-only">Search ID, camera, or zone</span>
          <Search size={20} strokeWidth={1.7} className="pointer-events-none absolute left-3.5 top-3.5 text-ui-muted" />
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && (query ? setQuery("") : e.currentTarget.blur())}
            placeholder="Search ID, camera, or zone"
            data-testid="search-input"
            className="h-12 w-full rounded-md bg-ui-panel pl-11 pr-9 text-base placeholder:text-sm placeholder:text-ui-muted md:text-sm"
          />
          {!query && <kbd className="pointer-events-none absolute right-4 top-4 hidden font-sans text-[13px] leading-4 text-ui-muted md:block">/</kbd>}
        </label>
        <Select label="Camera" className="hidden md:block" value={filters.camera ?? ""} onChange={(v) => setFilters({ ...filters, camera: v || undefined })}>
          <option value="">All cameras</option>
          {cameras.map((c) => <option key={c} value={c}>{cameraName(c)}</option>)}
        </Select>
        <Select label="Event type" className="hidden xl:block" value={filters.type ?? ""} onChange={(v) => setFilters({ ...filters, type: (v || undefined) as EventType | undefined })}>
          <option value="">All event types</option>
          {EVENT_TYPES.map((t) => <option key={t} value={t}>{eventLabel(t)}</option>)}
        </Select>
        <Select label="Date" className="hidden xl:block" value={dateKey} onChange={(v) => setFilters({ ...filters, date: dates.find((d) => d.key === v) })}>
          <option value="">All dates</option>
          {dates.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
        </Select>
        <Select label="Status" className="hidden md:block" value={filters.status ?? ""} onChange={(v) => setFilters({ ...filters, status: (v || undefined) as IncidentStatus | undefined })}>
          <option value="">All statuses</option>
          <option value="new">New</option>
          <option value="acknowledged">Acknowledged</option>
        </Select>
        <button
          type="button"
          onClick={() => setDialog("filters")}
          aria-haspopup="dialog"
          aria-label="Filters"
          data-testid="open-filters"
          className="flex h-12 w-[54px] shrink-0 items-center justify-center gap-3 rounded-md bg-ui-panel text-[13px] font-medium transition-colors hover:bg-ui-control md:w-auto md:px-3.5 xl:hidden"
        >
          <span className="max-md:hidden">Filters</span> <ListFilter size={18} strokeWidth={1.7} className="text-ui-accent" />
        </button>
      </div>

      {chips.length > 0 && (
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          {chips.map((c) => (
            <button
              key={c.label}
              type="button"
              onClick={c.clear}
              aria-label={`Remove filter ${c.label}`}
              className="inline-flex h-11 max-w-full items-center gap-2.5 rounded-md bg-ui-active px-2.5 text-[11px] font-medium text-ui-accent transition-colors hover:bg-ui-control-hover"
            >
              <span className="truncate">{c.label}</span> <X size={14} />
            </button>
          ))}
          <button type="button" onClick={clearAll} className="h-11 rounded-md bg-ui-panel px-3.5 text-[13px] font-medium transition-colors hover:bg-ui-control">
            Clear all
          </button>
        </div>
      )}

      <div className="mt-4 flex items-baseline justify-between gap-4 text-xs text-ui-muted md:mt-6">
        <p aria-live="polite">
          {state.phase === "ready" && (
            <>
              <strong className="mr-3 font-semibold text-ui-text" data-testid="incident-count">{count}</strong>
              {items.length === 1 ? "incident" : "incidents"}
            </>
          )}
        </p>
        <p className="text-[11px]"><span className="max-md:hidden">Time zone: </span>UTC+05:00</p>
      </div>

      <div className="mt-3 flex flex-1 flex-col">
        {state.phase === "loading" ? (
          <LoadingRows />
        ) : state.phase !== "ready" ? (
          <div className={statePanel}>
            <IncidentsStateMessage state={state} onRetry={() => void reload()} />
          </div>
        ) : items.length === 0 ? (
          <div className={statePanel}>
            {chips.length ? (
              <StatePanel
                testId="incidents-empty"
                icon={<Search size={32} strokeWidth={1.4} />}
                title="No matching incidents"
                body={query && state.nextCursor ? "Search covers the incidents loaded so far. Load more to look further back." : "Change or clear the filters to see other incidents."}
                action={<button type="button" onClick={clearAll} className={solidButton}>Clear all</button>}
              />
            ) : (
              <StatePanel
                testId="incidents-empty"
                icon={<Check size={32} strokeWidth={1.4} />}
                title="No incidents yet"
                body="New events will appear here when your cameras detect activity."
                action={<button type="button" onClick={() => void reload()} className={solidButton}>Refresh incidents</button>}
              />
            )}
          </div>
        ) : (
          <>
            <div className="hidden overflow-hidden rounded-lg md:block">
              <table className="w-full text-left" data-testid="incidents-table">
                <caption className="sr-only">Incidents, newest first</caption>
                <thead className="bg-ui-side text-[11px] uppercase text-ui-muted">
                  <tr className="h-11 [&>th]:px-3 [&>th]:font-semibold [&>th:first-child]:pl-5">
                    <th scope="col">Event<span className="xl:hidden"> / Camera / Zone</span></th>
                    <th scope="col" className="max-xl:hidden">Camera</th>
                    <th scope="col" className="max-xl:hidden">Zone</th>
                    <th scope="col" aria-sort="descending">Date &amp; time <span aria-hidden>↓</span></th>
                    <th scope="col">Status</th>
                    <th scope="col"><span className="sr-only">Review</span></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((inc) => (
                    <tr
                      key={inc.id}
                      data-testid="incident-row"
                      onClick={() => setReviewing(inc)}
                      className="group h-[74px] cursor-pointer border-b border-ui-line bg-ui-panel transition-colors last:border-0 hover:bg-ui-control [&>td]:px-3"
                    >
                      <td className="relative pl-5!">
                        {inc.status === "new" && <span className="absolute bottom-3 left-0 top-3 w-[3px] rounded-full bg-ui-danger" />}
                        <span className="block text-sm font-medium leading-[17px]">{eventLabel(inc.event_type)}</span>
                        <span className="mt-1.5 block text-xs leading-4 text-ui-muted xl:hidden">
                          {[cameraName(inc.camera_id), cameraCode(inc.camera_id)].filter(Boolean).join(" · ")} / {zoneName(inc.zone_id)}
                        </span>
                        <span className="mt-1 block text-[11px] leading-[13px] text-ui-muted xl:mt-[7px]">{[shortId(inc.id), entriesLabel(inc)].filter(Boolean).join(" · ")}</span>
                      </td>
                      <td className="max-xl:hidden">
                        <span className="block text-sm leading-[17px]">{cameraName(inc.camera_id)}</span>
                        {cameraCode(inc.camera_id) && <span className="mt-[7px] block text-[11px] leading-[13px] text-ui-muted">{cameraCode(inc.camera_id)}</span>}
                      </td>
                      <td className="text-[13px] text-ui-muted max-xl:hidden">{zoneName(inc.zone_id)}</td>
                      <td className="whitespace-nowrap tabular-nums">
                        <span className="block text-sm font-medium leading-[17px]">{clockPKT(inc.occurred_at)}</span>
                        <span className="mt-[7px] block text-[11px] leading-[13px] text-ui-muted">{dayPKT(inc.occurred_at)}</span>
                      </td>
                      <td><IncidentStatusBadge status={inc.status} className="group-hover:bg-ui-control-hover" /></td>
                      <td className="w-[110px] xl:w-[150px]">
                        <button
                          type="button"
                          data-review-row
                          aria-label={`Review ${shortId(inc.id)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setReviewing(inc);
                          }}
                          className="inline-flex h-11 items-center gap-2 rounded-md px-2 text-[13px] font-medium xl:gap-10"
                        >
                          Review <ArrowRight size={16} strokeWidth={1.7} className="text-ui-accent" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="space-y-2.5 md:hidden">
              {items.map((inc) => (
                <li key={inc.id} data-testid="incident-card">
                  <button type="button" data-review-row onClick={() => setReviewing(inc)} className="relative block w-full rounded-lg bg-ui-panel p-3.5 text-left transition-colors hover:bg-ui-control">
                    {inc.status === "new" && <span className="absolute bottom-3 left-0 top-3 w-[3px] rounded-full bg-ui-danger" />}
                    <span className="block text-sm font-semibold leading-[17px]">{eventLabel(inc.event_type)}</span>
                    <span className="mt-3 flex items-start justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] leading-4">{[cameraName(inc.camera_id), cameraCode(inc.camera_id)].filter(Boolean).join(" · ")}</span>
                        <span className="mt-2 block truncate text-xs leading-4 text-ui-muted">{[entriesLabel(inc), zoneName(inc.zone_id)].filter(Boolean).join(" · ")}</span>
                      </span>
                      <IncidentStatusBadge status={inc.status} className="h-[25px]! w-[102px]! shrink-0 px-2! text-[11px]!" />
                    </span>
                    <span className="mt-3.5 flex items-center justify-between gap-3">
                      <span className="tabular-nums">
                        <span className="block text-sm font-medium leading-[17px]">{clockPKT(inc.occurred_at)}</span>
                        <span className="mt-1 block text-[11px] leading-[13px] text-ui-muted">{dayPKT(inc.occurred_at)}</span>
                      </span>
                      <span className="flex items-center gap-1.5 pr-4 text-[13px] font-medium">
                        Review <ArrowRight size={16} strokeWidth={1.7} className="text-ui-accent" />
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {state.phase === "ready" && state.nextCursor && (
          <div className="mt-5 flex justify-center">
            <button type="button" disabled={loadingMore} onClick={() => void loadMore()} className={quietButton}>
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          </div>
        )}
      </div>

      <div className="mt-6 flex flex-wrap justify-between gap-x-8 gap-y-2 text-[11px] text-ui-muted">
        <p>{state.phase === "ready" && items.length > 0 && !state.nextCursor && "End of incident history · All times UTC+05:00"}</p>
        <p className="hidden gap-x-4 xl:flex" aria-hidden>
          <span>/ Search</span>
          <span>F Filters</span>
          <span>Enter Review newest</span>
          <span>? Help</span>
        </p>
      </div>

      <IncidentFiltersDialog
        open={dialog === "filters"}
        onClose={() => setDialog(null)}
        filters={filters}
        onChange={setFilters}
        cameras={cameras}
        resultText={state.phase === "ready" ? `Show ${count} ${count === "1" ? "result" : "results"}` : "Show results"}
      />
      <IncidentReviewDialog incident={reviewing} onClose={() => setReviewing(null)} onUpdated={onUpdated} />
    </div>
  );
}

const statePanel = "flex min-h-[360px] flex-1 items-center justify-center rounded-lg bg-ui-panel";

function LoadingRows() {
  return (
    <div className="flex-1 rounded-lg bg-ui-panel p-5" role="status" data-testid="incidents-loading">
      <p className="text-sm font-semibold">Loading incidents…</p>
      <p className="mt-2 text-xs text-ui-muted">This usually takes a moment.</p>
      <div className="mt-7 animate-pulse space-y-9" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i}>
            <div className="h-2.5 w-[60%] max-w-[280px] rounded bg-ui-control" />
            <div className="mt-3 h-2 w-[36%] max-w-[170px] rounded bg-ui-control" />
          </div>
        ))}
      </div>
    </div>
  );
}

function Select({ label, value, onChange, className, children }: { label: string; value: string; onChange: (v: string) => void; className: string; children: React.ReactNode }) {
  return (
    <label className={`relative min-w-0 max-w-[216px] flex-1 ${className}`}>
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-12 w-full cursor-pointer appearance-none truncate rounded-md bg-ui-panel pl-[13px] pr-10 text-[13px] font-medium transition-colors hover:bg-ui-control">
        {children}
      </select>
      <ChevronDown size={18} strokeWidth={1.7} className="pointer-events-none absolute right-3.5 top-[15px] text-ui-muted" />
    </label>
  );
}
