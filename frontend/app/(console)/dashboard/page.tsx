"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, LayoutGrid, Maximize, PanelRight, VideoOff } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import LiveCameraTile from "@/components/LiveCameraTile";
import LiveMonitoring from "@/components/live/LiveMonitoring";
import { LIVE_CONTROL_URL } from "@/lib/liveControl";
import RecordedTile from "@/components/RecordedTile";
import Select from "@/components/Select";
import StatePanel, { quietButton } from "@/components/StatePanel";
import { useConsoleData } from "@/components/console/ConsoleData";
import { CameraActivity, CameraPanels, RecordedPanels } from "@/components/console/ExpandedCamera";
import type { FeedState } from "@/components/console/FeedCard";
import ProofCard from "@/components/response/ProofCard";
import IncidentReviewDialog from "@/components/console/IncidentReviewDialog";
import MonitoringOverview from "@/components/console/MonitoringOverview";
import PeopleCount from "@/components/console/PeopleCount";
import RecentIncidents from "@/components/console/RecentIncidents";
import { type CameraInfo, MONITORED_CAMERA, RECORDED_CAMERAS, SITE_NAME } from "@/lib/cameras";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { measureLog, nowMs, pushBounded } from "@/lib/live";
import { useDetectionStatus } from "@/lib/useDetectionStatus";
import { useIncidents } from "@/lib/useIncidents";
import type { Incident } from "@/types/incident";

const ALL = [...(MONITORED_CAMERA ? [MONITORED_CAMERA] : []), ...RECORDED_CAMERAS];
const AREAS: Record<string, string> = { all: "All areas", ...Object.fromEntries(ALL.map((c) => [c.area, c.area])) };
const STATUSES = { all: "All statuses", live: "Live", preview: "Preview", stale: "Stale", offline: "Offline", recorded: "Recorded" };
const EDITOR_ROLES = ["supervisor", "admin"]; // a hint for showing the button: the API decides

export default function DashboardPage() {
  // useSearchParams needs a Suspense boundary in a prerendered page.
  return (
    <Suspense>
      <Dashboard />
    </Suspense>
  );
}

function Dashboard() {
  const { live, streamStatus, refreshMs, unhandled, newCount } = useConsoleData();
  const router = useRouter();
  const params = useSearchParams();
  const expanded = ALL.find((c) => c.id === params.get("camera")) ?? null;
  const { state: auth } = useAuth();

  const recent = useIncidents({ limit: 5, refreshMs, live });
  const ofCamera = useIncidents({ limit: 50, cameraId: PREVIEW_CAMERA_ID || undefined, refreshMs, live });
  const detection = useDetectionStatus(live, PREVIEW_CAMERA_ID);

  const [feed, setFeed] = useState<FeedState>("connecting");
  const [area, setArea] = useState("all");
  const [status, setStatus] = useState<keyof typeof STATUSES>("all");
  const [layout, setLayout] = useState<"grid" | "focus">("grid");
  const [showPeople, setShowPeople] = useState(true);
  const [showZones, setShowZones] = useState(true);
  const [reviewing, setReviewing] = useState<Incident | null>(null);
  const media = useRef<HTMLDivElement>(null);
  const recordedMedia = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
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
    (camera: CameraInfo | null) => {
      const next = new URLSearchParams(window.location.search);
      if (camera) next.set("camera", camera.id);
      else next.delete("camera");
      const qs = next.toString();
      router.push(`/dashboard${qs ? `?${qs}` : ""}`, { scroll: false });
    },
    [router],
  );
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    const before = wasExpanded.current;
    if (before === expanded) return;
    wasExpanded.current = expanded;
    document.getElementById("main")?.scrollTo(0, 0);
    if (expanded) back.current?.focus();
    else if (before) {
      const tile = grid.current?.querySelector(`[data-camera="${before.id}"]`);
      tile?.scrollIntoView({ block: "nearest" });
      tile?.querySelector<HTMLElement>('button[aria-label^="Expand"]')?.focus({ preventScroll: true });
    }
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.fullscreenElement && !document.querySelector("dialog[open]")) setExpanded(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [expanded, setExpanded]);

  const onUpdated = (incident: Incident) => {
    setReviewing(incident);
    for (const list of [recent, ofCamera, unhandled]) list.applyUpdate(incident);
  };

  const inArea = (c: CameraInfo) => area === "all" || c.area === area;
  const shown = (c: CameraInfo) =>
    expanded ? c.id === expanded.id : inArea(c) && (status === "all" || status === (c === MONITORED_CAMERA ? feed : "recorded"));
  const anyShown = ALL.some(shown);
  const isLive = expanded === MONITORED_CAMERA;
  const canEditZones = auth.status === "signed-in" && EDITOR_ROLES.includes(auth.role ?? "");

  return (
    <div className="p-4 pb-6 sm:p-7">
      {expanded ? (
        <div className="mb-6 sm:mb-[34px]">
          <button
            ref={back}
            type="button"
            onClick={() => setExpanded(null)}
            className="-ml-2 -mt-2 flex h-11 items-center gap-2.5 rounded-md px-2 text-xs text-ui-muted transition-colors hover:text-ui-text"
          >
            <ArrowLeft size={16} strokeWidth={1.7} /> All camera feeds
          </button>
          <div className="mt-1 flex flex-wrap items-end gap-x-6 gap-y-4">
            <div className="min-w-0">
              <h1 className="truncate text-2xl font-semibold leading-[33px] sm:text-[27px]">{expanded.name}</h1>
              <p className="mt-[7px] text-xs text-ui-muted">
                {expanded.code}&nbsp; /&nbsp; {expanded.area}&nbsp; /&nbsp; {SITE_NAME}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
              <Toggle on={showPeople} onChange={setShowPeople}>
                <span className="sm:hidden">People</span>
                <span className="max-sm:hidden">Person detections</span>
              </Toggle>
              {isLive && (
                <Toggle on={showZones} onChange={setShowZones}>
                  <span className="sm:hidden">Zones</span>
                  <span className="max-sm:hidden">Restricted zones</span>
                </Toggle>
              )}
              <button
                type="button"
                aria-label="Full screen"
                onClick={() => void (isLive ? media : recordedMedia).current?.requestFullscreen?.().catch(() => undefined)}
                className="flex size-11 items-center justify-center rounded-md bg-ui-panel text-ui-text transition-colors hover:bg-ui-control"
              >
                <Maximize size={20} strokeWidth={1.7} />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <MonitoringOverview feed={feed} signedIn={auth.status === "signed-in"} streaming={auth.status === "signed-in" && streamStatus === "open"} />
      )}

      {/* Below the desktop layout the incident list comes after every camera, so say here that something waits. */}
      {!expanded && newCount && newCount !== "0" && (
        <Link href="/incidents" className="mb-4 flex min-h-11 items-center gap-2.5 rounded-md bg-ui-danger-bg px-3.5 text-[13px] font-medium text-ui-danger-text transition-[filter] hover:brightness-110 xl:hidden" data-testid="dashboard-new-incidents">
          <span className="size-1.5 shrink-0 rounded-full bg-ui-danger" />
          {newCount} new {newCount === "1" ? "incident needs" : "incidents need"} review
          <ArrowRight size={16} strokeWidth={1.7} className="ml-auto shrink-0" />
        </Link>
      )}

      {/* Side by side on desktop, so the camera feeds stay near the top. A connected camera's video takes the full width.
          Kept mounted while a camera is expanded, so live video and a shared camera are not dropped. */}
      {auth.status === "signed-in" && (
        <div className={expanded ? "hidden" : `mb-7 grid grid-cols-[minmax(0,1fr)] gap-4 sm:gap-6 ${LIVE_CONTROL_URL ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] xl:has-[figure]:grid-cols-[minmax(0,1fr)]" : ""}`}>
          <PeopleCount live={live} detection={detection} cameraId={PREVIEW_CAMERA_ID} />
          {LIVE_CONTROL_URL && <LiveMonitoring />}
        </div>
      )}
      {auth.status === "signed-in" && !expanded && <ProofCard />}

      <div className="flex flex-col gap-6 xl:flex-row xl:items-start">
        <section className="min-w-0 flex-1" aria-label={expanded ? "Camera" : "Camera feeds"}>
          {!expanded && (
            <div className="mb-[22px] flex flex-wrap items-center gap-2.5">
              <h2 className="text-[17px] font-semibold leading-[21px]">Camera feeds</h2>
              <span className="mr-auto text-xs text-ui-muted">{ALL.length} cameras</span>
              <div className="flex w-full flex-wrap gap-2.5 sm:w-auto">
                <Select label="Area" value={area} onChange={setArea} className="flex-1 sm:w-[155px] sm:flex-none">
                  {Object.entries(AREAS).map(([k, text]) => <option key={k} value={k}>{text}</option>)}
                </Select>
                <Select label="Status" value={status} onChange={setStatus} className="flex-1 sm:w-[155px] sm:flex-none">
                  {Object.entries(STATUSES).map(([k, text]) => <option key={k} value={k}>{text}</option>)}
                </Select>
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

          <div className={expanded || layout === "focus" ? "grid gap-4" : "grid gap-4 sm:grid-cols-2"} ref={grid}>
            {/* Hidden rather than removed, so a filter or another expanded view does not drop the video connection. */}
            {MONITORED_CAMERA && (
              <div className={shown(MONITORED_CAMERA) ? "min-w-0" : "hidden"} data-camera={MONITORED_CAMERA.id}>
                <LiveCameraTile
                  camera={MONITORED_CAMERA}
                  live={live}
                  expanded={isLive && !!expanded}
                  focus={layout === "focus"}
                  onExpand={() => setExpanded(MONITORED_CAMERA)}
                  onState={setFeed}
                  mediaRef={media}
                  showPeople={showPeople}
                  showZones={showZones}
                  action={
                    canEditZones && (
                      <Link href={`/zones?camera=${MONITORED_CAMERA.id}`} className="relative flex h-9 items-center rounded-md bg-ui-control px-3.5 text-xs font-medium text-ui-text transition-colors after:absolute after:-inset-1 hover:bg-ui-control-hover">
                        Edit zone
                      </Link>
                    )
                  }
                />
              </div>
            )}
            {RECORDED_CAMERAS.map((cam) => (
              <div key={cam.id} className={shown(cam) ? "min-w-0" : "hidden"} data-camera={cam.id}>
                <RecordedTile
                  camera={cam}
                  expanded={expanded?.id === cam.id}
                  focus={layout === "focus"}
                  onExpand={() => setExpanded(cam)}
                  mediaRef={expanded?.id === cam.id ? recordedMedia : undefined}
                  showPeople={showPeople}
                />
              </div>
            ))}
          </div>

          {expanded ? (
            isLive && <CameraActivity state={ofCamera.state} onReview={setReviewing} />
          ) : (
            <>
              {!anyShown && (
                <div className="rounded-[10px] border border-ui-line bg-ui-panel">
                  <StatePanel
                    compact
                    icon={<VideoOff size={22} strokeWidth={1.4} />}
                    title="No cameras match"
                    body="Change the area or status to see other cameras."
                    action={
                      <button
                        type="button"
                        onClick={() => {
                          setArea("all");
                          setStatus("all");
                        }}
                        className={quietButton}
                      >
                        Show all cameras
                      </button>
                    }
                  />
                </div>
              )}
              <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-xs" aria-label="Status key">
                <li className="text-ui-muted"><span className="font-semibold text-ui-ok">LIVE</span>&nbsp; Real-time stream</li>
                <li className="text-ui-muted"><span className="font-semibold text-ui-accent">PREVIEW</span>&nbsp; Timed snapshots</li>
                <li className="text-ui-muted"><span className="font-semibold text-ui-warn">STALE</span>&nbsp; Frozen image</li>
                <li className="text-ui-muted"><span className="font-semibold text-ui-danger">OFFLINE</span>&nbsp; No connection</li>
                <li className="text-ui-muted"><span className="font-semibold text-ui-muted">RECORDED</span>&nbsp; Saved footage</li>
              </ul>
            </>
          )}
        </section>

        <aside aria-label={expanded ? "Camera details" : "Latest incidents"} className="w-full shrink-0 xl:w-[340px]">
          {!expanded ? (
            <RecentIncidents state={recent.state} onReview={setReviewing} onRetry={() => void recent.reload()} />
          ) : isLive ? (
            <CameraPanels state={ofCamera.state} detection={detection} onReview={setReviewing} onRetry={() => void ofCamera.reload()} />
          ) : (
            <RecordedPanels />
          )}
        </aside>
      </div>

      <IncidentReviewDialog incident={reviewing} onClose={() => setReviewing(null)} onUpdated={onUpdated} />
    </div>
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
      className={`flex size-11 items-center justify-center rounded-md transition-colors ${active ? "bg-ui-active text-ui-accent dark:bg-[#21333f]" : "bg-ui-panel text-ui-muted hover:bg-ui-control hover:text-ui-text"}`}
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
      className={`flex h-11 items-center gap-2 rounded-md px-3.5 text-xs font-medium transition-colors ${on ? "bg-ui-active text-ui-accent dark:bg-[#162c35]" : "bg-ui-panel text-ui-muted hover:bg-ui-control"}`}
    >
      <Check size={14} className={on ? "" : "invisible"} /> {children}
    </button>
  );
}
