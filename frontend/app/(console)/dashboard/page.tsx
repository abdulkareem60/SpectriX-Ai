"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Check, ChevronDown, LayoutGrid, Maximize, PanelRight } from "lucide-react";
import CameraCard, { type CameraInfo } from "@/components/CameraCard";
import LiveCameraTile from "@/components/LiveCameraTile";
import { useConsoleData } from "@/components/console/ConsoleData";
import { CameraActivity, CameraPanels } from "@/components/console/ExpandedCamera";
import type { FeedState } from "@/components/console/FeedCard";
import IncidentReviewDialog from "@/components/console/IncidentReviewDialog";
import MonitoringOverview from "@/components/console/MonitoringOverview";
import RecentIncidents from "@/components/console/RecentIncidents";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { measureLog, nowMs, pushBounded } from "@/lib/live";
import { useDetectionStatus } from "@/lib/useDetectionStatus";
import { useIncidents } from "@/lib/useIncidents";
import type { Incident } from "@/types/incident";

// SAMPLE tiles: the API has no camera list or camera status yet. When NEXT_PUBLIC_PREVIEW_CAMERA_ID is set,
// the first tile is that camera's real video or preview.
const sampleCameras: CameraInfo[] = [
  { id: "cam-sample-01", name: "Sample camera 1" },
  { id: "cam-sample-02", name: "Sample camera 2" },
  { id: "cam-sample-03", name: "Sample camera 3" },
  { id: "cam-sample-04", name: "Sample camera 4" },
];
const shownSamples = PREVIEW_CAMERA_ID ? sampleCameras.slice(1) : sampleCameras;
const camCode = (index: number) => `CAM ${String(index + 1).padStart(2, "0")}`;

const SOURCES = { all: "All cameras", connected: "Real camera", sample: "Samples only" };
const STATUSES = { all: "All statuses", live: "Live", preview: "Preview", stale: "Stale", offline: "Offline" };

export default function DashboardPage() {
  // useSearchParams needs a Suspense boundary in a prerendered page.
  return (
    <Suspense>
      <Dashboard />
    </Suspense>
  );
}

function Dashboard() {
  const { live, streamStatus, refreshMs, unhandled } = useConsoleData();
  const router = useRouter();
  const params = useSearchParams();
  const expanded = !!PREVIEW_CAMERA_ID && params.get("camera") === PREVIEW_CAMERA_ID;

  const recent = useIncidents({ limit: 5, refreshMs, live });
  const ofCamera = useIncidents({ limit: 50, cameraId: PREVIEW_CAMERA_ID || undefined, refreshMs, live });
  const detection = useDetectionStatus(live, PREVIEW_CAMERA_ID);

  const [feed, setFeed] = useState<FeedState>("connecting");
  const [source, setSource] = useState<keyof typeof SOURCES>("all");
  const [status, setStatus] = useState<keyof typeof STATUSES>("all");
  const [layout, setLayout] = useState<"grid" | "focus">("grid");
  const [showPeople, setShowPeople] = useState(true);
  const [showZones, setShowZones] = useState(true);
  const [reviewing, setReviewing] = useState<Incident | null>(null);
  const media = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);

  // ?measure=1: record when each pushed alert arrived (for the alert-latency check).
  useEffect(() => {
    const log = measureLog();
    if (!live || !log) return;
    return live.onIncident((p, receivedAt) => {
      pushBounded(log.incidents, { received: receivedAt, server: Date.parse(p.server_time), occurred: Date.parse(p.incident.occurred_at), outcome: p.outcome, id: p.incident.id });
    });
  }, [live]);
  useEffect(() => {
    const log = measureLog();
    if (!log || recent.state.phase !== "ready") return;
    const shown = nowMs();
    for (const inc of recent.state.items) {
      for (const rec of log.incidents) if (rec.id === inc.id && rec.shown === undefined) rec.shown = shown;
    }
  }, [recent.state]);

  // The expanded camera has its own address, so Back, reload and shared links work.
  const setExpanded = useCallback(
    (open: boolean) => {
      const next = new URLSearchParams(window.location.search);
      if (open) next.set("camera", PREVIEW_CAMERA_ID);
      else next.delete("camera");
      const qs = next.toString();
      router.push(`/dashboard${qs ? `?${qs}` : ""}`, { scroll: false });
    },
    [router],
  );
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    if (wasExpanded.current === expanded) return;
    wasExpanded.current = expanded;
    document.getElementById("main")?.scrollTo(0, 0);
    if (expanded) back.current?.focus();
    else media.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.fullscreenElement && !document.querySelector("dialog[open]")) setExpanded(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [expanded, setExpanded]);

  const onUpdated = (incident: Incident) => {
    setReviewing(incident);
    for (const list of [recent, ofCamera, unhandled]) list.applyUpdate(incident);
  };

  const cameraShown = expanded || (source !== "sample" && (status === "all" || status === feed));
  const samplesShown = source !== "connected" && status === "all";

  return (
    <div className="p-4 sm:p-7">
      {expanded ? (
        <div className="mb-6 sm:mb-[34px]">
          <button
            ref={back}
            type="button"
            onClick={() => setExpanded(false)}
            className="-ml-2 flex h-11 items-center gap-2.5 rounded-md px-2 text-xs text-ui-muted transition-colors hover:text-ui-text sm:-my-3"
          >
            <ArrowLeft size={16} strokeWidth={1.7} /> All camera feeds
          </button>
          <div className="mt-2 flex flex-wrap items-end gap-x-6 gap-y-4 sm:mt-5">
            <div className="min-w-0">
              <h1 className="truncate text-2xl font-semibold leading-[34px] sm:text-[28px]">{PREVIEW_CAMERA_ID}</h1>
              <p className="mt-2 text-xs text-ui-muted">{camCode(0)}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
              <Toggle on={showPeople} onChange={setShowPeople}>Person detections</Toggle>
              <Toggle on={showZones} onChange={setShowZones}>Restricted zones</Toggle>
              <button
                type="button"
                aria-label="Full screen"
                onClick={() => void media.current?.requestFullscreen?.().catch(() => undefined)}
                className="flex h-11 w-[50px] items-center justify-center rounded-md bg-ui-panel text-ui-muted transition-colors hover:bg-ui-control hover:text-ui-text"
              >
                <Maximize size={20} strokeWidth={1.7} />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <MonitoringOverview feed={feed} streaming={streamStatus === "open"} />
      )}

      <div className="flex flex-col gap-6 xl:flex-row xl:items-start">
        <section className="min-w-0 flex-1" aria-label={expanded ? "Camera" : "Camera feeds"}>
          {!expanded && (
            <div className="mb-[22px] flex flex-wrap items-center gap-2.5">
              <h2 className="text-[17px] font-semibold leading-[21px]">Camera feeds</h2>
              <span className="mr-auto text-[11px] text-ui-muted">
                {PREVIEW_CAMERA_ID ? "1 camera" : "No camera set"} · {shownSamples.length} samples
              </span>
              <div className="flex w-full flex-wrap gap-2.5 sm:w-auto">
                <Select label="Cameras" value={source} onChange={setSource} options={SOURCES} />
                <Select label="Status" value={status} onChange={setStatus} options={STATUSES} />
                <div className="hidden gap-2 sm:flex" role="group" aria-label="Layout">
                  <LayoutButton label="Grid view" active={layout === "grid"} onClick={() => setLayout("grid")}>
                    <LayoutGrid size={18} strokeWidth={1.7} />
                  </LayoutButton>
                  <LayoutButton label="Focus view" active={layout === "focus"} onClick={() => setLayout("focus")}>
                    <PanelRight size={18} strokeWidth={1.7} />
                  </LayoutButton>
                </div>
              </div>
            </div>
          )}

          <div className={expanded || layout === "focus" ? "grid gap-4" : "grid gap-4 sm:grid-cols-2"}>
            {PREVIEW_CAMERA_ID && (
              // Hidden rather than removed, so a filter does not drop the video connection.
              <div className={cameraShown ? "min-w-0" : "hidden"}>
                <LiveCameraTile
                  cameraId={PREVIEW_CAMERA_ID}
                  live={live}
                  code={camCode(0)}
                  expanded={expanded}
                  onExpand={() => setExpanded(true)}
                  onState={setFeed}
                  mediaRef={media}
                  showPeople={showPeople}
                  showZones={showZones}
                />
              </div>
            )}
            {!expanded &&
              samplesShown &&
              shownSamples.map((cam, i) => <CameraCard key={cam.id} camera={cam} code={camCode(i + (PREVIEW_CAMERA_ID ? 1 : 0))} />)}
          </div>

          {expanded ? (
            <CameraActivity state={ofCamera.state} onReview={setReviewing} />
          ) : (
            <>
              {!samplesShown && (!cameraShown || !PREVIEW_CAMERA_ID) && (
                <p className="rounded-[10px] border border-ui-line bg-ui-panel p-8 text-center text-[13px] text-ui-muted">No camera matches these filters.</p>
              )}
              <ul className="mt-2.5 flex flex-wrap gap-x-8 gap-y-1.5 text-[10px]" aria-label="Status key">
                <li className="text-ui-ok">LIVE&nbsp; Real-time stream</li>
                <li className="text-ui-accent">PREVIEW&nbsp; Timed snapshots</li>
                <li className="text-ui-warn">STALE&nbsp; Frozen image</li>
                <li className="text-ui-danger">OFFLINE&nbsp; No connection</li>
                <li className="text-ui-muted">SAMPLE&nbsp; Placeholder, not a camera</li>
              </ul>
            </>
          )}
        </section>

        <aside className="w-full shrink-0 xl:w-[340px]">
          {expanded ? (
            <CameraPanels state={ofCamera.state} detection={detection} onReview={setReviewing} onRetry={() => void ofCamera.reload()} />
          ) : (
            <RecentIncidents state={recent.state} onReview={setReviewing} onRetry={() => void recent.reload()} />
          )}
        </aside>
      </div>

      <IncidentReviewDialog incident={reviewing} onClose={() => setReviewing(null)} onUpdated={onUpdated} />
    </div>
  );
}

function Select<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: Record<T, string> }) {
  return (
    <label className="relative flex-1 sm:flex-none">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="h-11 w-full cursor-pointer appearance-none rounded-md bg-ui-panel pl-[13px] pr-9 text-xs transition-colors hover:bg-ui-control sm:h-9 sm:w-[155px]"
      >
        {(Object.keys(options) as T[]).map((k) => (
          <option key={k} value={k}>
            {options[k]}
          </option>
        ))}
      </select>
      <ChevronDown size={18} strokeWidth={1.7} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ui-muted" />
    </label>
  );
}

function LayoutButton({ label, active, onClick, children }: { label: string; active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={`flex h-9 w-10 items-center justify-center rounded-md transition-colors ${active ? "bg-ui-active text-ui-accent" : "bg-ui-panel text-ui-muted hover:bg-ui-control hover:text-ui-text"}`}
    >
      {children}
    </button>
  );
}

function Toggle({ on, onChange, children }: { on: boolean; onChange: (on: boolean) => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      className={`flex h-8 items-center gap-2.5 rounded-md px-[11px] text-[11px] font-medium transition-colors max-sm:h-11 sm:min-w-[150px] ${on ? "bg-ui-active text-ui-accent" : "bg-ui-panel text-ui-muted hover:bg-ui-control"}`}
    >
      <Check size={14} className={on ? "" : "invisible"} /> {children}
    </button>
  );
}
