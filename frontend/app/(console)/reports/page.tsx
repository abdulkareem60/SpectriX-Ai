"use client";

import { useRef, useState } from "react";
import { Check, FileSearch, FileText, Info, Loader } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import IncidentsStateMessage from "@/components/IncidentsStateMessage";
import { IncidentStatusBadge } from "@/components/IncidentBadges";
import PageHeader from "@/components/PageHeader";
import StatePanel, { quietButton } from "@/components/StatePanel";
import IncidentReviewDialog from "@/components/console/IncidentReviewDialog";
import { CustomRangeDialog, card, cardTitle } from "@/components/insights/InsightsControls";
import { isSupervisor } from "@/components/navigation";
import { cameraCode, cameraName, zoneName } from "@/lib/cameras";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { shortId } from "@/lib/incidents";
import {
  type Period,
  cameraOptions,
  countBy,
  dateTimePKT,
  dayFromInput,
  dayLabel,
  dayToInput,
  pad2,
  periodRange,
  periodText,
  pktDay,
  timePKT,
  zoneOptions,
} from "@/lib/insights";
import { toApiError } from "@/lib/api";
import { createReport, download, matchesReport } from "@/lib/report";
import { useNow } from "@/lib/time";
import { useIncidentPeriod } from "@/lib/useIncidentPeriod";
import type { Incident, IncidentStatus } from "@/types/incident";

type PeriodKey = "today" | "yesterday" | "7d" | "30d" | "month" | "custom";
const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
  { key: "month", label: "This month" },
  { key: "custom", label: "Custom range…" },
];
const MAX_DAYS = 366;
const ROWS_SHOWN = 8;

function periodFor(key: PeriodKey, today: number, custom: Period | null): Period {
  switch (key) {
    case "today":
      return { first: today, last: today };
    case "yesterday":
      return { first: today - 1, last: today - 1 };
    case "30d":
      return { first: today - 29, last: today };
    case "month":
      return { first: dayFromInput(`${dayToInput(today).slice(0, 7)}-01`) ?? today, last: today };
    case "custom":
      return custom ?? { first: today - 6, last: today };
    default:
      return { first: today - 6, last: today };
  }
}

const option = (on: boolean) =>
  `flex min-h-11 min-w-0 items-center justify-center break-words rounded-md px-1 py-1.5 text-center text-[13px] transition-colors [&_.opt]:text-xs ${
    on ? "bg-ui-active font-semibold text-ui-text ring-1 ring-ui-accent" : "bg-ui-control hover:bg-ui-control-hover"
  }`;

export default function ReportsPage() {
  const { state: auth } = useAuth();
  if (auth.status === "signed-in" && !isSupervisor(auth.role)) {
    return (
      <div className="flex min-h-full items-center justify-center p-4 sm:p-7">
        <div className={`${card} w-full max-w-[480px]`}>
          <StatePanel
            testId="reports-no-access"
            icon={<FileText size={32} strokeWidth={1.4} className="text-ui-accent" />}
            as="h1"
            title="Reports are for supervisors and administrators"
            body="Ask a supervisor if you need a report."
          />
        </div>
      </div>
    );
  }
  return <Reports />;
}

function Reports() {
  const { state: auth, getToken } = useAuth();
  const now = useNow();
  const today = now === null ? null : pktDay(now);
  const [key, setKey] = useState<PeriodKey>("7d");
  const [custom, setCustom] = useState<Period | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [camera, setCamera] = useState<string | undefined>();
  const [zone, setZone] = useState<string | undefined>();
  const [status, setStatus] = useState<IncidentStatus | undefined>();
  const [snapshots, setSnapshots] = useState(true);
  const [notes, setNotes] = useState(true);
  const [format, setFormat] = useState<"pdf" | "xlsx">("pdf");
  const [reviewing, setReviewing] = useState<Incident | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const working = useRef(false);

  const period = today === null ? null : periodFor(key, today, custom);
  const range = period && periodRange(period);
  const { state, reload, applyUpdate } = useIncidentPeriod(range?.from ?? null, range?.to ?? null);
  const all = state.phase === "ready" ? state.items : [];
  const items = all.filter((i) => matchesReport(i, { camera, zone, status }));
  const cameras = cameraOptions(all, PREVIEW_CAMERA_ID ? [PREVIEW_CAMERA_ID] : []);
  const zones = zoneOptions(all);
  const uid = auth.status === "signed-in" ? auth.user.uid : null;

  const choosePeriod = (k: PeriodKey) => (k === "custom" ? setRangeOpen(true) : setKey(k));
  const formatLabel = format === "pdf" ? "PDF" : "XLSX";

  const create = async () => {
    if (!period || auth.status !== "signed-in" || working.current) return;
    working.current = true;
    setOutcome(null);
    try {
      const file = await createReport({ format, period, camera, zone, status, snapshots, notes }, { name: auth.email ?? "a signed-in user" }, getToken, setProgress);
      download(file.blob, file.name);
      setOutcome({ ok: true, text: [`${formatLabel} report created with ${file.count} ${file.count === 1 ? "incident" : "incidents"}: ${file.name}.`, ...file.notices].join(" ") });
    } catch (e) {
      console.error("Report:", e);
      setOutcome({ ok: false, text: `The report wasn’t created. ${toApiError(e).message}` });
    } finally {
      working.current = false;
      setProgress(null);
    }
  };

  const formAndFile = (
    <>
      <fieldset className="mt-6">
        <legend className="text-[13px] font-semibold">Include</legend>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <CheckBox label="Snapshots (PDF only)" checked={snapshots && format === "pdf"} disabled={format !== "pdf"} onChange={setSnapshots} />
          <CheckBox label="Acknowledgement notes" checked={notes} onChange={setNotes} />
        </div>
      </fieldset>
    </>
  );

  const createBar = (
    <div className="max-md:grid max-md:grid-cols-[132px_minmax(0,1fr)] max-md:items-center max-md:gap-x-3">
      <div role="group" aria-label="Format" className="grid grid-cols-2 gap-1 rounded-lg bg-ui-control p-1">
        {(["pdf", "xlsx"] as const).map((f) => (
          <button key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)} className={`flex h-9 items-center justify-center rounded-md px-1.5 text-[13px] transition-colors max-md:h-11 ${format === f ? "bg-ui-active font-semibold text-ui-accent" : "text-ui-muted hover:bg-ui-control-hover hover:text-ui-text"}`}>
            <span className="max-md:hidden">{f === "pdf" ? "PDF · readable" : "XLSX · one row per incident"}</span>
            <span className="md:hidden">{f.toUpperCase()}</span>
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => void create()}
        disabled={!!progress || state.phase !== "ready"}
        data-testid="create-report"
        className="flex h-11 w-full items-center justify-center gap-2 md:mt-3 rounded-md bg-ui-solid text-[13px] font-semibold text-ui-on-solid transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
      >
        {progress && <Loader size={16} className="animate-spin" aria-hidden />}
        {progress ?? `Create ${formatLabel} report`}
      </button>
      {outcome && (
        <p className={`mt-2.5 flex gap-2 text-xs max-md:col-span-2 leading-[18px] ${outcome.ok ? "text-ui-muted" : "text-ui-danger-text"}`} role={outcome.ok ? "status" : "alert"} data-testid="report-outcome">
          {outcome.ok ? <Check size={14} className="mt-0.5 shrink-0 text-ui-ok" aria-hidden /> : <Info size={14} className="mt-0.5 shrink-0" aria-hidden />}
          <span className="min-w-0 break-words">{outcome.text}</span>
        </p>
      )}
    </div>
  );

  return (
    <div className="p-4 pb-6 max-md:pb-0 sm:p-7">
      <PageHeader title="Reports" subtitle="All times UTC+05:00" />

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[440px_minmax(0,1fr)]">
        <section className={`${card} p-4 sm:p-5`} aria-labelledby="new-report">
          <h2 id="new-report" className={cardTitle}>New report</h2>

          <Group title="1. Period" cols="grid-cols-2 md:grid-cols-3 xl:grid-cols-2">
            {PERIODS.map((p) => (
              <button key={p.key} type="button" aria-pressed={key === p.key} onClick={() => choosePeriod(p.key)} className={option(key === p.key)}>
                {p.label}
              </button>
            ))}
          </Group>
          <p className="mt-3 text-xs text-ui-muted">{period ? periodText(period) : " "}</p>

          <Group title="2. Cameras" cols="grid-cols-2 md:grid-cols-3">
            <button type="button" aria-pressed={!camera} onClick={() => setCamera(undefined)} className={option(!camera)}><span className="opt">All cameras</span></button>
            {cameras.map((c) => (
              <button key={c} type="button" aria-pressed={camera === c} onClick={() => setCamera(c)} className={option(camera === c)}>
                <span className="opt leading-tight">{[cameraName(c), cameraCode(c)].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
          </Group>

          <Group title="3. Zones" cols="grid-cols-2 md:grid-cols-3">
            <button type="button" aria-pressed={!zone} onClick={() => setZone(undefined)} className={option(!zone)}><span className="opt">All zones</span></button>
            {zones.map((z) => (
              <button key={z} type="button" aria-pressed={zone === z} onClick={() => setZone(z)} className={option(zone === z)}>
                <span className="opt leading-tight">{zoneName(z)}</span>
              </button>
            ))}
          </Group>

          <Group title="4. Status" cols="grid-cols-3">
            {([undefined, "new", "acknowledged"] as const).map((s) => (
              <button key={s ?? "all"} type="button" aria-pressed={status === s} onClick={() => setStatus(s)} className={option(status === s)}>
                {s === undefined ? "All statuses" : s === "new" ? "New" : "Acknowledged"}
              </button>
            ))}
          </Group>

          <h3 className="mt-6 text-[13px] font-semibold">5. Event</h3>
          <p className="mt-3 text-[13px]">Restricted zone entries and possible weapons</p>
          <p className="mt-1 text-xs text-ui-muted">Both are included. A possible weapon is a detector&apos;s guess for an operator to check.</p>

          {formAndFile}
          <p className="mt-3 text-xs text-ui-muted">Uses saved incident records. Statuses are as of the moment you create the report.</p>
          {/* Stays in view while the choices scroll, so the main action never drops below the fold. */}
          <div className="sticky bottom-0 -mx-5 -mb-5 mt-5 rounded-b-xl border-t border-ui-line bg-ui-panel px-5 pb-5 pt-4 max-md:hidden">{createBar}</div>
        </section>

        <section className={`${card} min-w-0 p-4 sm:p-5`} aria-labelledby="check-results">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="check-results" className={cardTitle}>Check results</h2>
            {state.phase === "ready" && <p className="text-xs text-ui-muted">Updated {timePKT(state.loadedAt.toISOString())}</p>}
          </div>
          {state.phase === "loading" || !period ? (
            <p className="flex min-h-[300px] items-center justify-center gap-2.5 text-[13px] text-ui-muted" role="status">
              <Loader size={18} className="animate-spin" /> Checking saved incidents…
            </p>
          ) : state.phase !== "ready" ? (
            <div className="flex min-h-[300px] items-center justify-center">
              <IncidentsStateMessage state={state} onRetry={() => void reload()} />
            </div>
          ) : (
            <Results
              items={items}
              period={period}
              truncated={state.truncated}
              uid={uid}
              onReview={setReviewing}
              onTryWeek={key === "7d" ? null : () => setKey("7d")}
              camera={camera}
            />
          )}
          <p className="mt-4 text-xs text-ui-muted">Detections are possible incidents until an operator reviews them.</p>
        </section>
      </div>

      {/* Phones: format and create stay at the bottom of the screen. */}
      <div className="sticky bottom-0 z-10 -mx-4 mt-4 border-t border-ui-line bg-ui-page/95 px-4 pb-3 pt-3 backdrop-blur md:hidden">{createBar}</div>

      {today !== null && period && (
        <CustomRangeDialog
          open={rangeOpen}
          onClose={() => setRangeOpen(false)}
          period={period}
          today={today}
          maxDays={MAX_DAYS}
          onApply={(p) => {
            setCustom(p);
            setKey("custom");
          }}
        />
      )}
      <IncidentReviewDialog
        incident={reviewing}
        onClose={() => setReviewing(null)}
        onUpdated={(i) => {
          applyUpdate(i);
          setReviewing(i);
        }}
      />
    </div>
  );
}

function Group({ title, cols, children }: { title: string; cols: string; children: React.ReactNode }) {
  return (
    <fieldset className="mt-6 first-of-type:mt-5">
      <legend className="text-[13px] font-semibold">{title}</legend>
      <div className={`mt-3 grid gap-2 ${cols}`}>{children}</div>
    </fieldset>
  );
}

function CheckBox({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`flex min-h-11 items-center gap-3 text-[13px] ${disabled ? "text-ui-muted" : "cursor-pointer"}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
      <span className="flex size-5 shrink-0 items-center justify-center rounded border border-ui-line bg-ui-control text-ui-on-solid peer-checked:border-ui-solid peer-checked:bg-ui-solid peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ui-accent" aria-hidden>
        {checked && <Check size={14} strokeWidth={2.5} />}
      </span>
      {label}
    </label>
  );
}

function Results({ items, period, truncated, uid, onReview, onTryWeek, camera }: { items: Incident[]; period: Period; truncated: boolean; uid: string | null; onReview: (i: Incident) => void; onTryWeek: (() => void) | null; camera?: string }) {
  const [showAll, setShowAll] = useState(false);
  const acknowledged = items.filter((i) => i.status === "acknowledged").length;
  const byCamera = countBy(items, (i) => i.camera_id, cameraName);
  const byZone = countBy(items, (i) => i.zone_id ?? "", zoneName);
  const rows = showAll ? items : items.slice(0, ROWS_SHOWN);
  const when = period.first === period.last ? `on ${dayLabel(period.first)}` : `between ${dayLabel(period.first)} and ${dayLabel(period.last)}`;

  return (
    <>
      <div className="mt-5 grid grid-cols-3 gap-2.5">
        <Count value={items.length} label="Incidents" />
        <Count value={acknowledged} label="Acknowledged" tone="text-ui-ok" />
        <Count value={items.length - acknowledged} label="New" tone="text-ui-danger" />
      </div>

      {truncated && (
        <p className="mt-4 rounded-lg border border-ui-warn-line bg-ui-warn-bg px-4 py-2.5 text-xs" role="status">
          This period has more than 1,000 incidents. Only the newest 1,000 are checked here. Choose a shorter period.
        </p>
      )}

      {items.length === 0 ? (
        <div className="mt-5 flex min-h-[300px] items-center justify-center rounded-lg bg-ui-side">
          <StatePanel
            testId="reports-empty"
            icon={<FileSearch size={30} strokeWidth={1.4} />}
            title="No incidents match these choices"
            body={`${camera ? cameraName(camera) : "Your cameras"} had no restricted-zone incidents ${when}.`}
            action={onTryWeek && <button type="button" onClick={onTryWeek} className={quietButton}>Try Last 7 days</button>}
          />
        </div>
      ) : (
        <>
          <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs leading-5">
            <Breakdown label="By camera" counts={byCamera} />
            <Breakdown label="By zone" counts={byZone} />
          </dl>
          <div className="relative mt-4 overflow-x-auto rounded" role="region" aria-label="Incidents in this report" tabIndex={0}>
            <table className="w-full min-w-[680px] text-left text-[13px]">
              <caption className="sr-only">Incidents in this report, newest first</caption>
              <thead className="text-xs uppercase text-ui-muted">
                <tr className="h-10 border-y border-ui-line [&>th]:pr-3 [&>th]:font-semibold">
                  <th scope="col">Incident</th>
                  <th scope="col">Date &amp; time</th>
                  <th scope="col">Camera</th>
                  <th scope="col">Zone</th>
                  <th scope="col">Status</th>
                  <th scope="col">Acknowledged</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.id} className="h-[52px] border-b border-ui-line [&>td]:pr-3">
                    <td>
                      <button type="button" onClick={() => onReview(i)} className="inline-flex h-11 items-center whitespace-nowrap font-medium text-ui-accent underline underline-offset-2" aria-label={`Review ${shortId(i.id)}`}>
                        {shortId(i.id)}
                      </button>
                    </td>
                    <td className="whitespace-nowrap tabular-nums">{dateTimePKT(i.occurred_at)}</td>
                    <td className="whitespace-nowrap">{cameraName(i.camera_id)}</td>
                    <td>{zoneName(i.zone_id)}</td>
                    <td>
                      <IncidentStatusBadge status={i.status} />
                    </td>
                    <td className="text-xs">
                      {i.status === "acknowledged" ? (
                        <>
                          <span className="block tabular-nums">{i.acknowledged_at ? timePKT(i.acknowledged_at) : "—"}</span>
                          {i.acknowledged_by && uid === i.acknowledged_by && <span className="block text-xs text-ui-muted">By you</span>}
                        </>
                      ) : (
                        <span aria-label="Not acknowledged">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {items.length > ROWS_SHOWN && (
            <button type="button" onClick={() => setShowAll((v) => !v)} className={`${quietButton} mt-4`}>
              {showAll ? "Show fewer" : `Show all ${items.length} incidents`}
            </button>
          )}
        </>
      )}
    </>
  );
}

function Breakdown({ label, counts }: { label: string; counts: { label: string; count: number }[] }) {
  return (
    <>
      <dt className="text-ui-muted">{label}</dt>
      <dd className="flex min-w-0 flex-wrap gap-x-4">
        {counts.map((c) => (
          <span key={c.label} className="min-w-0 break-words">
            {c.label} <span className="font-semibold tabular-nums">{c.count}</span>
          </span>
        ))}
      </dd>
    </>
  );
}

function Count({ value, label, tone = "text-ui-text" }: { value: number; label: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-ui-side px-3.5 py-3 sm:px-4">
      <p className={`text-[28px] font-medium leading-9 tabular-nums ${tone}`}>{pad2(value)}</p>
      <p className="mt-1 text-[13px] text-ui-muted">{label}</p>
    </div>
  );
}
