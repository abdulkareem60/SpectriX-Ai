"use client";

import { useState } from "react";
import { ArrowRight, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import IncidentsStateMessage from "@/components/IncidentsStateMessage";
import { IncidentStatusBadge, ReviewOutcomeLabel } from "@/components/IncidentBadges";
import { useConsoleData } from "@/components/console/ConsoleData";
import IncidentFiltersDialog, { type IncidentFilters } from "@/components/console/IncidentFiltersDialog";
import IncidentReviewDialog from "@/components/console/IncidentReviewDialog";
import IncidentSearchDialog from "@/components/console/IncidentSearchDialog";
import { formatPKT } from "@/lib/api";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { eventLabel, matchesSearch, shortId } from "@/lib/incidents";
import { usePageShortcuts } from "@/lib/shortcuts";
import { useIncidents } from "@/lib/useIncidents";
import type { Incident } from "@/types/incident";

const PAGE_SIZE = 25;
const control =
  "inline-flex h-11 items-center gap-2 rounded-md bg-ui-panel px-3.5 text-xs font-medium transition-colors hover:bg-ui-control disabled:opacity-50 sm:h-9";

export default function IncidentsPage() {
  const [filters, setFilters] = useState<IncidentFilters>({});
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<"filters" | "search" | null>(null);
  const [reviewing, setReviewing] = useState<Incident | null>(null);
  const [cameras, setCameras] = useState<string[]>(PREVIEW_CAMERA_ID ? [PREVIEW_CAMERA_ID] : []);
  const { unhandled } = useConsoleData();
  const { state, reload, loadMore, loadingMore, applyUpdate } = useIncidents({
    limit: PAGE_SIZE,
    status: filters.status,
    cameraId: filters.camera,
    occurredFrom: filters.date?.from,
    occurredTo: filters.date?.to,
  });

  const loaded = state.phase === "ready" ? state.items : [];
  const items = loaded.filter((i) => matchesSearch(i, query));
  // Remember every camera seen, so the filter keeps its options once the list is narrowed to one camera.
  const unseen = [...new Set(loaded.map((i) => i.camera_id))].filter((c) => !cameras.includes(c));
  if (unseen.length) setCameras([...cameras, ...unseen].sort());

  const chips = [
    filters.camera && { label: filters.camera, clear: () => setFilters({ ...filters, camera: undefined }) },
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
    if (key === "/") setDialog("search");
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

  const countText = state.phase === "ready" ? `${items.length}${state.nextCursor ? "+" : ""}` : "";

  return (
    <div className="mx-auto max-w-[1400px] p-4 sm:p-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-[34px] sm:text-[28px]">Incidents</h1>
          <p className="mt-2 text-[13px] leading-5 text-ui-muted">Newest first · times in PKT · detections are possible incidents until reviewed</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setDialog("search")} aria-haspopup="dialog" className={control}>
            <Search size={16} strokeWidth={1.7} className="text-ui-muted" /> Search
          </button>
          <button type="button" onClick={() => setDialog("filters")} aria-haspopup="dialog" className={control} data-testid="open-filters">
            <SlidersHorizontal size={16} strokeWidth={1.7} className="text-ui-muted" /> Filters
          </button>
          <button type="button" onClick={() => void reload()} className={control}>
            <RefreshCw size={15} strokeWidth={1.7} className="text-ui-muted" /> Refresh
          </button>
        </div>
      </div>

      {chips.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {chips.map((c) => (
            <button
              key={c.label}
              type="button"
              onClick={c.clear}
              aria-label={`Remove filter ${c.label}`}
              className="inline-flex h-9 max-w-full items-center gap-2 rounded-md bg-ui-active px-3 text-xs font-medium text-ui-accent transition-colors hover:bg-ui-control-hover"
            >
              <span className="truncate">{c.label}</span> <X size={14} />
            </button>
          ))}
          <button type="button" onClick={clearAll} className="h-9 px-2 text-xs text-ui-muted underline-offset-2 hover:underline">
            Clear all
          </button>
        </div>
      )}

      <div className="mt-5 overflow-hidden rounded-xl border border-ui-line bg-ui-side">
        {state.phase !== "ready" ? (
          <div className="flex min-h-72 items-center justify-center">
            <IncidentsStateMessage state={state} onRetry={() => void reload()} />
          </div>
        ) : items.length === 0 ? (
          <div className="flex min-h-72 flex-col items-center justify-center p-6 text-center" data-testid="incidents-empty">
            <p className="text-lg font-semibold">{chips.length ? "No matching incidents" : "No incidents recorded yet"}</p>
            <p className="mt-1.5 max-w-sm text-xs leading-[18px] text-ui-muted">
              {query && state.nextCursor
                ? "Search covers the incidents loaded so far. Load more to search further back."
                : chips.length
                  ? "Change or clear the filters to see other incidents."
                  : "New incidents appear here when the worker reports someone in a restricted zone."}
            </p>
            {chips.length > 0 && (
              <button type="button" onClick={clearAll} className="mt-4 h-10 rounded-md bg-ui-control px-4 text-xs font-medium transition-colors hover:bg-ui-control-hover">
                Clear all
              </button>
            )}
          </div>
        ) : (
          <>
            <table className="hidden w-full text-left text-xs lg:table" data-testid="incidents-table">
              <caption className="sr-only">Incidents, newest first</caption>
              <thead className="border-b border-ui-line text-[11px] text-ui-muted">
                <tr className="h-11 [&>th]:px-3 [&>th]:font-medium [&>th:first-child]:pl-5">
                  <th scope="col">Incident</th>
                  <th scope="col">Occurred</th>
                  <th scope="col">Camera</th>
                  <th scope="col">Zone</th>
                  <th scope="col" className="hidden xl:table-cell">Track</th>
                  <th scope="col">Score</th>
                  <th scope="col" className="hidden xl:table-cell">Events</th>
                  <th scope="col">Status</th>
                  <th scope="col">Review</th>
                  <th scope="col"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ui-line">
                {items.map((inc) => (
                  <tr
                    key={inc.id}
                    data-testid="incident-row"
                    onClick={() => setReviewing(inc)}
                    className={`h-14 cursor-pointer transition-colors hover:bg-ui-control [&>td]:px-3 ${inc.status === "new" ? "shadow-[inset_2px_0_0_var(--ui-danger)]" : ""}`}
                  >
                    <td className="pl-5!">
                      <span className="block text-[13px] font-medium">{eventLabel(inc.event_type)}</span>
                      <span className="mt-0.5 block text-[11px] text-ui-muted">{shortId(inc.id)}</span>
                    </td>
                    <td className="whitespace-nowrap tabular-nums">{formatPKT(inc.occurred_at)}</td>
                    <td className="break-words">{inc.camera_id}</td>
                    <td className="break-words">{inc.zone_id}</td>
                    <td className="hidden tabular-nums xl:table-cell">{inc.track_id}</td>
                    <td className="tabular-nums">{inc.detection_score.toFixed(2)}</td>
                    <td className="hidden tabular-nums xl:table-cell">{inc.event_count}</td>
                    <td><IncidentStatusBadge status={inc.status} /></td>
                    <td><ReviewOutcomeLabel outcome={inc.review_outcome} /></td>
                    <td>
                      <button
                        type="button"
                        data-review-row
                        aria-label={`Review ${shortId(inc.id)}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setReviewing(inc);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-ui-accent"
                      >
                        Review <ArrowRight size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="divide-y divide-ui-line lg:hidden">
              {items.map((inc) => (
                <li key={inc.id} data-testid="incident-card">
                  <button
                    type="button"
                    data-review-row
                    onClick={() => setReviewing(inc)}
                    className={`w-full px-4 py-3.5 text-left transition-colors hover:bg-ui-control ${inc.status === "new" ? "shadow-[inset_2px_0_0_var(--ui-danger)]" : ""}`}
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span className="text-[13px] font-medium">{eventLabel(inc.event_type)}</span>
                      <IncidentStatusBadge status={inc.status} />
                    </span>
                    <span className="mt-2 block break-words text-[11px] text-ui-muted">
                      {inc.camera_id} · {inc.zone_id} · score {inc.detection_score.toFixed(2)}
                    </span>
                    <span className="mt-2 flex justify-between gap-3 text-[11px] tabular-nums">
                      {formatPKT(inc.occurred_at)} <span className="text-ui-muted">{shortId(inc.id)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {state.phase === "ready" && state.nextCursor && (
        <div className="mt-5 flex justify-center">
          <button type="button" disabled={loadingMore} onClick={() => void loadMore()} className={control}>
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      )}

      <IncidentFiltersDialog
        open={dialog === "filters"}
        onClose={() => setDialog(null)}
        filters={filters}
        onChange={setFilters}
        cameras={cameras}
        resultText={countText ? `Show ${countText} ${countText === "1" ? "result" : "results"}` : "Show results"}
      />
      <IncidentSearchDialog
        open={dialog === "search"}
        onClose={() => setDialog(null)}
        query={query}
        onSearch={setQuery}
        suggestions={[...cameras.slice(0, 2), ...(loaded[0] ? [shortId(loaded[0].id)] : [])]}
      />
      <IncidentReviewDialog incident={reviewing} onClose={() => setReviewing(null)} onUpdated={onUpdated} />
    </div>
  );
}
