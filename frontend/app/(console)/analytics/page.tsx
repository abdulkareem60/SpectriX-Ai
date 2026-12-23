"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ChartColumn, CircleAlert } from "lucide-react";
import IncidentsStateMessage from "@/components/IncidentsStateMessage";
import PageHeader from "@/components/PageHeader";
import { quietButton, solidButton } from "@/components/StatePanel";
import {
  type Choice,
  CustomRangeDialog,
  FilterButton,
  FilterChips,
  ScopeFilterDialog,
  type ScopeFilters,
  Segmented,
  SelectBox,
  card,
  cardTitle,
} from "@/components/insights/InsightsControls";
import { cameraName, zoneName } from "@/lib/cameras";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import {
  type DayCount,
  type Period,
  WEEKDAYS,
  ackDelay,
  byDay,
  byZone,
  cameraOptions,
  dayShortLabel,
  durationText,
  inPeriod,
  median,
  pad2,
  patternSentence,
  periodDays,
  periodRange,
  pktDay,
  previousPeriod,
  weekHourGrid,
  zoneOptions,
} from "@/lib/insights";
import { useNow } from "@/lib/time";
import { useIncidentPeriod } from "@/lib/useIncidentPeriod";
import type { Incident } from "@/types/incident";

type PeriodKey = "today" | "7d" | "30d" | "custom";
const PERIODS: Choice<PeriodKey>[] = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
  { key: "custom", label: "Custom" },
];
/** Fewer than this and the hour-of-week pattern says nothing useful. */
const PATTERN_MIN = 10;
const MAX_CUSTOM_DAYS = 90;

function periodFor(key: PeriodKey, today: number, custom: Period | null): Period {
  if (key === "today") return { first: today, last: today };
  if (key === "30d") return { first: today - 29, last: today };
  if (key === "custom" && custom) return custom;
  return { first: today - 6, last: today };
}

const comparisonText = (p: Period, key: PeriodKey) => (key === "today" ? "yesterday" : `previous ${periodDays(p)} days`);

export default function AnalyticsPage() {
  const now = useNow();
  const today = now === null ? null : pktDay(now);
  const [key, setKey] = useState<PeriodKey>("7d");
  const [custom, setCustom] = useState<Period | null>(null);
  const [filters, setFilters] = useState<ScopeFilters>({});
  const [dialog, setDialog] = useState<"filter" | "custom" | null>(null);

  const period = today === null ? null : periodFor(key, today, custom);
  const before = period && previousPeriod(period);
  // One read covers this period and the one before it, for the comparison.
  const range = period && before ? { from: periodRange(before).from, to: periodRange(period).to } : null;
  const { state, reload } = useIncidentPeriod(range?.from ?? null, range?.to ?? null);

  const all = state.phase === "ready" ? state.items : [];
  const scoped = all.filter((i) => (!filters.camera || i.camera_id === filters.camera) && (!filters.zone || i.zone_id === filters.zone));
  const current = period ? scoped.filter((i) => inPeriod(i, period)) : [];
  const previous = before ? scoped.filter((i) => inPeriod(i, before)) : [];

  const choosePeriod = (k: PeriodKey) => (k === "custom" ? setDialog("custom") : setKey(k));
  const show30 = () => setKey("30d");
  const filterCount = Number(!!filters.camera) + Number(!!filters.zone);

  return (
    <div className="p-4 pb-6 sm:p-7">
      <PageHeader title="Analytics" subtitle="Patterns in restricted-zone incidents · times in UTC+05:00">
        <div className="flex items-center gap-3 max-md:hidden">
          <Segmented label="Period" choices={PERIODS} value={key} onChange={choosePeriod} />
          <FilterButton onClick={() => setDialog("filter")} count={filterCount} />
        </div>
      </PageHeader>

      <div className="mt-4 flex gap-3 md:hidden">
        <SelectBox
          label="Period"
          className="flex-1"
          choices={key === "custom" && period ? PERIODS.map((p) => (p.key === "custom" ? { ...p, label: `${periodDays(period)} days, custom` } : p)) : PERIODS}
          value={key}
          onChange={choosePeriod}
        />
        <FilterButton onClick={() => setDialog("filter")} count={filterCount} />
      </div>
      {filterCount > 0 && (
        <div className="mt-3 md:mt-4">
          <FilterChips filters={filters} onChange={setFilters} />
        </div>
      )}
      {key === "custom" && period && (
        <p className="mt-2 text-xs text-ui-muted">
          {dayShortLabel(period.first)} – {dayShortLabel(period.last)} ·{" "}
          <button type="button" onClick={() => setDialog("custom")} className="relative text-ui-accent underline underline-offset-2 after:absolute after:-inset-x-2 after:-inset-y-3.5">
            Change
          </button>
        </p>
      )}

      <div className="mt-4">
        {state.phase === "loading" || !period || !before || now === null ? (
          <LoadingView />
        ) : state.phase !== "ready" ? (
          state.phase === "error" && state.error.kind !== "unauthenticated" && state.error.kind !== "forbidden" ? (
            <ErrorView message={state.error.message} onRetry={() => void reload()} />
          ) : (
            <div className={`${card} flex min-h-[360px] items-center justify-center`}>
              <IncidentsStateMessage state={state} onRetry={() => void reload()} />
            </div>
          )
        ) : (
          <Ready
            items={current}
            previous={previous}
            period={period}
            periodKey={key}
            now={now}
            truncated={state.truncated}
            onShow30={key === "30d" ? null : show30}
          />
        )}
      </div>

      <ScopeFilterDialog
        open={dialog === "filter"}
        onClose={() => setDialog(null)}
        filters={filters}
        onApply={setFilters}
        cameras={cameraOptions(all, PREVIEW_CAMERA_ID ? [PREVIEW_CAMERA_ID] : [])}
        zones={zoneOptions(all)}
      />
      {today !== null && period && (
        <CustomRangeDialog
          open={dialog === "custom"}
          onClose={() => setDialog(null)}
          period={period}
          today={today}
          maxDays={MAX_CUSTOM_DAYS}
          onApply={(p) => {
            setCustom(p);
            setKey("custom");
          }}
        />
      )}
    </div>
  );
}

function Ready({ items, previous, period, periodKey, now, truncated, onShow30 }: { items: Incident[]; previous: Incident[]; period: Period; periodKey: PeriodKey; now: number; truncated: boolean; onShow30: (() => void) | null }) {
  const waiting = items.filter((i) => i.status === "new");
  const oldest = waiting.reduce<number | null>((min, i) => Math.min(min ?? Infinity, Date.parse(i.occurred_at)), null);
  const delays = items.map(ackDelay).filter((d): d is number => d !== null);
  const med = median(delays);
  const zones = byZone(items);
  const top = zones[0];
  const diff = items.length - previous.length;
  const emptyTitle = periodKey === "today" ? "No incidents today" : periodKey === "custom" ? "No incidents in this period" : `No incidents in the last ${periodDays(period)} days`;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Tile
          value={pad2(items.length)}
          label="Incidents"
          hint={
            !items.length ? (
              "No incidents in this period"
            ) : diff === 0 ? (
              `Same as ${comparisonText(period, periodKey)}`
            ) : (
              <span className="inline-flex items-center gap-1">
                {diff > 0 ? <ArrowUp size={11} aria-hidden /> : <ArrowDown size={11} aria-hidden />}
                <span className="sr-only">{diff > 0 ? "up" : "down"}</span>
                {Math.abs(diff)} vs {comparisonText(period, periodKey)}
              </span>
            )
          }
        />
        <Tile
          value={pad2(waiting.length)}
          tone={waiting.length ? "danger" : undefined}
          label="Waiting for review"
          hint={oldest !== null ? `Oldest waiting ${durationText(now - oldest)}` : "Nothing to review"}
        />
        <Tile
          value={med === null ? "–" : durationText(med)}
          tone={med === null ? undefined : "accent"}
          label="Median time to acknowledge"
          hint={delays.length ? `Across ${delays.length} acknowledged ${delays.length === 1 ? "incident" : "incidents"}` : "No acknowledged incidents"}
        />
        <Tile
          value={top ? zoneName(top.zone) : "–"}
          words={!!top}
          label="Busiest zone"
          hint={top ? `${top.count} ${top.count === 1 ? "incident" : "incidents"} · ${cameraName(top.camera)}` : "No recorded entries"}
        />
      </div>

      {truncated && (
        <p className="mt-3 rounded-lg border border-ui-warn-line bg-ui-warn-bg px-4 py-2.5 text-xs text-ui-text" role="status">
          This period has more incidents than Analytics can read at once. Figures cover the newest 1,000. Choose a shorter period for exact figures.
        </p>
      )}

      {items.length === 0 ? (
        <section className={`${card} mt-5 flex min-h-[350px] flex-col items-center justify-center p-6 text-center xl:mt-6`} role="status">
          <span className="flex size-[60px] items-center justify-center rounded-xl bg-ui-control text-ui-muted">
            <ChartColumn size={26} strokeWidth={1.5} />
          </span>
          <h2 className="mt-6 text-xl font-semibold">{emptyTitle}</h2>
          <p className="mt-2 text-[13px] text-ui-muted">No one entered a restricted zone on a monitored camera in this period.</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            {onShow30 && (
              <button type="button" onClick={onShow30} className={solidButton}>
                Show 30 days
              </button>
            )}
            <Link href="/zones" className={quietButton}>
              View zones
            </Link>
          </div>
        </section>
      ) : (
        <>
          <DailyChart days={byDay(items, period)} />
          <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-5 xl:mt-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] xl:gap-6">
            <WeekPattern items={items} onShow30={onShow30} />
            <section className={`${card} p-5`}>
              <h2 className={cardTitle}>Which zones?</h2>
              <ul className="mt-5 space-y-6">
                {zones.slice(0, 6).map((z) => (
                  <li key={z.key}>
                    <p className="flex justify-between gap-3 text-[13px] font-medium">
                      <span className="min-w-0 break-words">{z.label}</span>
                      <span className="tabular-nums">{z.count}</span>
                    </p>
                    <span className="mt-2.5 block h-2 overflow-hidden rounded-full bg-ui-control" aria-hidden>
                      <span className="block h-full rounded-full bg-ui-accent" style={{ width: `${(z.count / zones[0].count) * 100}%` }} />
                    </span>
                  </li>
                ))}
              </ul>
              {zones.length > 6 && <p className="mt-5 text-xs text-ui-muted">{zones.length - 6} more zones with fewer incidents.</p>}
            </section>
          </div>
        </>
      )}
    </>
  );
}

/** `words`: the value is a name, not a figure, so it is smaller and may take two lines. */
function Tile({ value, label, hint, tone, words }: { value: string; label: string; hint: React.ReactNode; tone?: "danger" | "accent"; words?: boolean }) {
  const color = tone === "danger" ? "text-ui-danger" : tone === "accent" ? "text-ui-accent" : "text-ui-text";
  return (
    <div className={`${card} min-w-0 px-4 py-3.5`}>
      <p className="text-[13px] font-medium leading-4 text-ui-muted">{label}</p>
      <p className={`mt-1.5 font-semibold tabular-nums ${color} ${words ? "line-clamp-2 break-words text-[17px] leading-[22px] sm:min-h-9 sm:text-xl sm:leading-9" : "whitespace-nowrap text-2xl leading-9 sm:text-[28px]"}`} title={words ? value : undefined}>
        {value}
      </p>
      <p className="mt-1 text-xs leading-4 text-ui-muted">{hint}</p>
    </div>
  );
}

function niceMax(n: number): number {
  if (n <= 3) return Math.max(n, 1);
  if (n <= 8) return Math.ceil(n / 2) * 2;
  const step = Math.pow(10, Math.floor(Math.log10(n)));
  return Math.ceil(n / (step / 2)) * (step / 2);
}

function DailyChart({ days }: { days: DayCount[] }) {
  const [asTable, setAsTable] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const max = niceMax(Math.max(...days.map((d) => d.newCount + d.acknowledged)));
  const ticks = max <= 3 ? Array.from({ length: max + 1 }, (_, i) => i) : [0, 1, 2, 3, 4].map((i) => Math.round((max / 4) * i));
  const dense = days.length > 14;
  const summary = (d: DayCount) => `${dayShortLabel(d.day)} · ${d.newCount + d.acknowledged} ${d.newCount + d.acknowledged === 1 ? "incident" : "incidents"} · ${d.newCount} new · ${d.acknowledged} acknowledged`;
  const shown = active === null ? null : days.find((d) => d.day === active);

  return (
    <section className={`${card} mt-5 p-5 xl:mt-6`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className={`${cardTitle} mr-auto`}>How many incidents?</h2>
        <p className="flex items-center gap-5 text-xs text-ui-muted" aria-hidden={asTable}>
          <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-ui-danger" /> New</span>
          <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-ui-ok" /> Acknowledged</span>
        </p>
        <button type="button" onClick={() => setAsTable((v) => !v)} className={quietButton}>
          {asTable ? "Show as chart" : "Show as table"}
        </button>
      </div>

      {asTable ? (
        <div className="relative mt-4 max-h-[320px] overflow-auto rounded" role="region" aria-label="Incidents per day" tabIndex={0}>
          <table className="w-full text-left text-[13px]">
            <caption className="sr-only">Incidents per day</caption>
            <thead className="text-xs uppercase text-ui-muted">
              <tr className="h-9 border-b border-ui-line [&>th]:font-semibold">
                <th scope="col">Day</th>
                <th scope="col" className="text-right">New</th>
                <th scope="col" className="text-right">Acknowledged</th>
                <th scope="col" className="text-right">Total</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {days.map((d) => (
                <tr key={d.day} className="h-10 border-b border-ui-line last:border-0">
                  <th scope="row" className="font-medium">{dayShortLabel(d.day)}</th>
                  <td className="text-right">{d.newCount}</td>
                  <td className="text-right">{d.acknowledged}</td>
                  <td className="text-right font-semibold">{d.newCount + d.acknowledged}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative mt-3">
          <p className="pointer-events-none absolute right-0 top-0 z-10 min-h-8 text-right" aria-live="polite">
            {shown && <span className="inline-block rounded-md border border-ui-line bg-ui-control px-4 py-2 text-xs">{summary(shown)}</span>}
          </p>
          <div className="relative ml-7 mt-[52px] h-[124px]">
            {ticks.map((t) => (
              <div key={t} className="absolute inset-x-0 border-t border-ui-line" style={{ bottom: `${(t / max) * 100}%` }} aria-hidden>
                <span className="absolute -left-7 -translate-y-1/2 text-xs text-ui-muted tabular-nums">{t}</span>
              </div>
            ))}
            <ul className="absolute inset-0 flex items-end" aria-label="Incidents per day">
              {days.map((d) => {
                const total = d.newCount + d.acknowledged;
                const on = active === d.day;
                return (
                  <li key={d.day} className="flex h-full flex-1 items-end justify-center">
                    <button
                      type="button"
                      aria-label={summary(d)}
                      onMouseEnter={() => setActive(d.day)}
                      onMouseLeave={() => setActive(null)}
                      onFocus={() => setActive(d.day)}
                      onBlur={() => setActive(null)}
                      className={`group flex h-full w-full items-end justify-center rounded-md ${dense ? "px-px" : "px-[12%]"}`}
                    >
                      <span
                        className={`flex w-full flex-col overflow-hidden rounded-[3px] ${on ? "outline-2 outline-offset-2 outline-ui-accent" : ""}`}
                        style={{ height: `${(total / max) * 100}%` }}
                      >
                        {d.newCount > 0 && <span className="w-full bg-ui-danger" style={{ height: `${(d.newCount / total) * 100}%` }} />}
                        {d.acknowledged > 0 && <span className="w-full flex-1 bg-ui-ok" />}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="ml-7 mt-2.5 flex" aria-hidden>
            {days.map((d, i) => (
              <span key={d.day} className="min-w-0 flex-1 whitespace-nowrap text-center text-[11px] text-ui-muted max-sm:tracking-tighter md:text-xs">
                {dense ? (
                  i % 5 === 0 || i === days.length - 1 ? dayShortLabel(d.day).split(" ").slice(1).join(" ") : ""
                ) : (
                  <>
                    <span className="md:hidden">{dayShortLabel(d.day).split(" ").slice(0, 2).join(" ")}</span>
                    <span className="max-md:hidden">{dayShortLabel(d.day)}</span>
                  </>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

const HEAT = ["bg-ui-control/60", "bg-ui-accent/25", "bg-ui-accent/45", "bg-ui-accent/70", "bg-ui-accent"];

function WeekPattern({ items, onShow30 }: { items: Incident[]; onShow30: (() => void) | null }) {
  const grid = weekHourGrid(items);
  const peak = Math.max(1, ...grid.flat());
  const level = (n: number) => (n === 0 ? 0 : Math.min(4, Math.ceil((n / peak) * 4)));

  return (
    <section className={`${card} min-w-0 p-5`}>
      <h2 className={cardTitle}>When do entries happen?</h2>
      {items.length < PATTERN_MIN ? (
        <div className="flex min-h-[220px] flex-col items-center justify-center text-center" role="status">
          <p className="text-[15px] font-semibold">Not enough incidents for a pattern yet.</p>
          <p className="mt-2.5 text-[13px] text-ui-muted">Patterns appear after about {PATTERN_MIN} incidents. Try a longer period.</p>
          {onShow30 && (
            <button type="button" onClick={onShow30} className={`${quietButton} mt-7`}>
              Show 30 days
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="relative mt-5 overflow-x-auto rounded" role="region" aria-label="Incidents by weekday and hour" tabIndex={0}>
            <table className="w-full min-w-[560px] table-fixed border-separate border-spacing-[3px] text-xs text-ui-muted">
              <caption className="sr-only">Incidents by weekday and hour, UTC+05:00</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-10"><span className="sr-only">Day</span></th>
                  {Array.from({ length: 24 }, (_, h) => (
                    <th key={h} scope="col" className="text-left font-normal">
                      {h % 3 === 0 ? String(h).padStart(2, "0") : <span className="sr-only">{String(h).padStart(2, "0")}</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.map((row, w) => (
                  <tr key={w}>
                    <th scope="row" className="pr-2 text-left font-normal">{WEEKDAYS[w]}</th>
                    {row.map((n, h) => (
                      <td key={h} className={`h-[19px] rounded-[3px] ${HEAT[level(n)]}`} title={`${WEEKDAYS[w]} ${String(h).padStart(2, "0")}:00 · ${n}`}>
                        <span className="sr-only">{n}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-ui-muted">
            <p>{patternSentence(grid)}</p>
            <p className="flex items-center gap-1.5 text-xs" aria-hidden>
              Fewer {HEAT.slice(1).map((c) => <span key={c} className={`size-2.5 rounded-sm ${c}`} />)} More
            </p>
          </div>
        </>
      )}
    </section>
  );
}

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <section className={`${card} flex min-h-[410px] flex-col items-center justify-center p-6 text-center`} role="alert">
      <span className="flex size-[60px] items-center justify-center rounded-xl bg-ui-danger-bg text-ui-danger">
        <CircleAlert size={26} strokeWidth={1.5} />
      </span>
      <h2 className="mt-6 text-xl font-semibold">Analytics couldn’t load</h2>
      <p className="mt-2 max-w-md text-[13px] text-ui-muted">{message}</p>
      <button type="button" onClick={onRetry} className={`${solidButton} mt-6`}>
        Try again
      </button>
    </section>
  );
}

function LoadingView() {
  const bar = "rounded bg-ui-control";
  return (
    <div role="status" aria-label="Loading analytics" className="animate-pulse">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`${card} flex h-[82px] items-center gap-3.5 p-3.5`}>
            <span className={`${bar} h-6 w-[52px]`} />
            <span className="flex-1 space-y-3">
              <span className={`${bar} block h-2.5 w-[55%]`} />
              <span className={`${bar} block h-2 w-[80%]`} />
            </span>
          </div>
        ))}
      </div>
      <div className={`${card} mt-5 h-[270px] p-5 xl:mt-6`} aria-hidden>
        <span className={`${bar} block h-4 w-[170px]`} />
        <div className="mt-10 flex h-[120px] items-end gap-[8%] px-4">
          {[30, 65, 24, 14, 80, 100, 45].map((h, i) => (
            <span key={i} className={`${bar} flex-1`} style={{ height: `${h}%` }} />
          ))}
        </div>
      </div>
      <p className="sr-only">Loading analytics…</p>
    </div>
  );
}
