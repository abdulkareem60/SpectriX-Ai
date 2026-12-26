"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, Loader, Plus, RefreshCw, TriangleAlert, VideoOff } from "lucide-react";
import { useAuth } from "../AuthProvider";
import StatePanel, { quietButton, solidButton } from "../StatePanel";
import Switch from "../Switch";
import ConfirmDialog from "../console/ConfirmDialog";
import { useConsoleData } from "../console/ConsoleData";
import { useCameraStill } from "./useCameraStill";
import { useZones } from "./useZones";
import ZoneCanvas from "./ZoneCanvas";
import { ApiError, saveZone, toApiError } from "@/lib/api";
import type { CameraInfo } from "@/lib/cameras";
import { liveCamera } from "@/lib/liveControl";
import { MIN_POINTS, polygonProblem, zoneIdFrom } from "@/lib/polygon";
import { clockPKT, dayPKT } from "@/lib/time";
import { useDetectionStatus } from "@/lib/useDetectionStatus";
import type { Zone, ZonePoint } from "@/types/zone";

const OLD_STILL_SECONDS = 60;
const NAME_MAX = 80;

interface Draft {
  base: Zone | null; // null = a new zone
  name: string;
  enabled: boolean;
  points: ZonePoint[];
  drawing: boolean;
}
type Shape = Pick<Draft, "points" | "drawing">;

const samePoints = (a: ZonePoint[], b: ZonePoint[]) => a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y);

function isDirty(d: Draft | null): boolean {
  if (!d) return false;
  if (!d.base) return d.points.length > 0 || d.name.trim() !== "";
  return d.name !== d.base.name || d.enabled !== d.base.enabled || !samePoints(d.points, d.base.points);
}

export default function ZoneEditor({ camera, canEdit }: { camera: CameraInfo; canEdit: boolean }) {
  const cameraId = camera.id;
  const router = useRouter();
  const { getToken } = useAuth();
  const { live, openHelp } = useConsoleData();
  const detection = useDetectionStatus(live, cameraId);
  const zones = useZones(cameraId);
  // Phone and laptop cameras: their detection status lives on the dashboard, not in this page's detection feed.
  const liveOnly = !!liveCamera(cameraId);
  const { state: stillState, refresh } = useCameraStill(cameraId);
  const still = stillState.phase === "ready" ? stillState.still : null;

  const [draft, setDraft] = useState<Draft | null>(null);
  const [mode, setMode] = useState<"view" | "edit" | "preview">("view");
  const [started, setStarted] = useState(false);
  /** What to do once the operator agrees to discard their changes. */
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const [history, setHistory] = useState<Shape[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; message: string; conflict: boolean } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  const list = zones.state.phase === "ready" ? zones.state.zones : [];
  const dirty = isDirty(draft);
  const problem = draft ? (draft.drawing && draft.points.length >= MIN_POINTS ? "Close the polygon to continue." : polygonProblem(draft.points)) : null;
  const pointsChanged = !!draft && !(draft.base && samePoints(draft.points, draft.base.points));
  // Points can be moved only over a picture. Name and alerts can still be changed without one.
  const shapeLocked = !canEdit || !still || mode !== "edit";
  const size = still ?? list[0]?.reference_frame ?? { width: 1280, height: 720 };

  // ---------------------------------------------------------------- leaving with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    const onLink = (e: MouseEvent) => {
      const link = (e.target as HTMLElement).closest?.("a[href]");
      if (link && !link.hasAttribute("target") && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        const href = link.getAttribute("href")!;
        setLeaving({ go: () => router.push(href) });
      }
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onLink, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onLink, true);
    };
  }, [dirty, router]);

  // ---------------------------------------------------------------- editing
  const show = (next: Draft | null, nextMode: typeof mode) => {
    setDraft(next);
    setMode(nextMode);
    setHistory([]);
    setSelected(null);
    setError(null);
    setSaved(null);
  };
  const fromZone = (zone: Zone): Draft => ({ base: zone, name: zone.name, enabled: zone.enabled, points: zone.points, drawing: false });
  /** Runs `go` now, or after the operator agrees to lose unsaved changes. */
  const guarded = (go: () => void) => (dirty ? setLeaving({ go }) : go());
  const view = (zone: Zone) => guarded(() => show(fromZone(zone), "view"));
  const startNew = () => guarded(() => show({ base: null, name: "", enabled: true, points: [], drawing: true }, "edit"));
  const cancel = () =>
    guarded(() => {
      const back = draft?.base ?? list[0];
      show(back ? fromZone(back) : null, "view");
    });
  // Open the first zone once the list arrives.
  if (!started && zones.state.phase === "ready") {
    setStarted(true);
    if (list[0]) show(fromZone(list[0]), "view");
  }

  const change = (patch: Partial<Draft>) => {
    setDraft((d) => d && { ...d, ...patch });
    setError(null);
  };
  const checkpoint = () => draft && setHistory((h) => [...h.slice(-49), { points: draft.points, drawing: draft.drawing }]);
  const undo = () => {
    const last = history.at(-1);
    if (!last || mode !== "edit") return;
    change(last);
    setHistory(history.slice(0, -1));
    setSelected(null);
  };
  const removePoint = (index: number) => {
    if (!draft || (!draft.drawing && draft.points.length <= MIN_POINTS)) return;
    checkpoint();
    change({ points: draft.points.filter((_, i) => i !== index) });
    setSelected(null);
  };
  const finish = () => {
    checkpoint();
    change({ drawing: false });
    if (!draft?.name) nameInput.current?.focus();
  };
  const redraw = () => {
    checkpoint();
    change({ points: [], drawing: true });
    setSelected(null);
  };
  const rectangle = () => {
    checkpoint();
    change({ points: [{ x: 0.35, y: 0.35 }, { x: 0.65, y: 0.35 }, { x: 0.65, y: 0.65 }, { x: 0.35, y: 0.65 }], drawing: false });
  };

  const undoRef = useRef(undo);
  useEffect(() => {
    undoRef.current = undo;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.matches("input:not([type=checkbox]), textarea, select");
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !typing) {
        e.preventDefault();
        undoRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // ---------------------------------------------------------------- saving
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || problem || busy) return;
    let frame = draft.base?.reference_frame;
    if (pointsChanged || !frame) {
      if (!still) return;
      // The preview may be a smaller copy of the frame the worker analyses, and the worker compares sizes. Record the
      // analysed size when the worker is reporting it and the shape is the same.
      const analysed = detection.frame;
      const full = analysed && Math.abs(analysed.width / analysed.height - still.width / still.height) < 0.01 ? analysed : still;
      frame = { width: full.width, height: full.height, captured_at: still.capturedAt };
    }
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const zone = await saveZone(await getToken(), {
        schema_version: "1.0",
        camera_id: cameraId,
        zone_id: draft.base?.zone_id ?? zoneIdFrom(draft.name, list.map((z) => z.zone_id)),
        name: draft.name.trim(),
        kind: "restricted",
        enabled: draft.enabled,
        version: (draft.base?.version ?? 0) + 1,
        points: draft.points,
        reference_frame: frame,
      });
      zones.apply(zone);
      show(fromZone(zone), "view");
      setSaved(`Saved as version ${zone.version}. The camera applies it automatically.`);
    } catch (err) {
      const conflict = err instanceof ApiError && err.code === "version_conflict";
      setError({
        conflict,
        title: conflict ? "A newer version exists" : err instanceof ApiError && err.kind === "network" ? "Save failed · connection lost" : "Save failed",
        message: conflict
          ? "Someone else saved this zone while you were editing. Nothing was overwritten. Load the latest version, then make your change again."
          : err instanceof ApiError && err.kind === "network"
            ? "Your draft is safe here. Check your connection, then retry. Do not close this page."
            : `${toApiError(err).message} Your draft is safe here.`,
      });
    } finally {
      setBusy(false);
    }
  };
  const loadLatest = async () => {
    const fresh = await zones.reload();
    const zone = fresh?.find((z) => z.zone_id === (draft?.base?.zone_id ?? zoneIdFrom(draft?.name ?? "", [])));
    if (zone) show(fromZone(zone), "view");
    else if (fresh) show(null, "view");
  };

  const canSave = !!draft && canEdit && dirty && !problem && draft.name.trim() !== "" && !busy && (!pointsChanged || !!still);

  const editing = mode === "edit";
  const offline = !still && stillState.phase !== "loading";
  const placed = draft?.points.length ?? 0;
  const status = offline
    ? { text: "CAMERA OFFLINE", tone: "text-ui-danger" }
    : !draft
      ? null
      : dirty || !draft.base
        ? { text: "UNSAVED CHANGES", tone: "text-ui-warn" }
        : draft.base.enabled
          ? { text: `ACTIVE · VERSION ${draft.base.version}`, tone: "text-ui-ok" }
          : { text: `ALERTS OFF · VERSION ${draft.base.version}`, tone: "text-ui-muted" };
  const step = !draft
    ? null
    : mode === "preview"
      ? { title: "03  Review and save", body: "Check the boundary on the picture. Saving replaces the current version." }
      : editing
        ? draft.drawing
          ? { title: "01  Draw boundary", body: "Add at least 3 points. Click the first point again to close the boundary." }
          : { title: "02  Refine boundary", body: "Select a point to move it. Drag a handle, or use the keyboard for precise adjustments." }
        : canEdit
          ? { title: `${draft.name} · Restricted entry`, body: draft.enabled ? "This boundary is active." : "This boundary is saved. Alerts are off." }
          : { title: "Boundary is protected", body: "You can inspect this boundary. Only supervisors and admins can make changes." };
  // One box explains the current step, or what is wrong.
  const hint = error
    ? { title: error.title, body: error.message, tone: "text-ui-danger", testId: "zone-error" }
    : saved && !dirty
      ? { title: "Boundary saved", body: saved, tone: "text-ui-ok", testId: "zone-saved" }
      : !draft || mode !== "edit"
        ? null
        : draft.drawing
          ? { title: "Draw on a stable image", body: "Click or tap to add points. Close on point 1. Undo removes your last point.", tone: "text-ui-accent", testId: "zone-hint" }
          : problem
            ? { title: "Boundary needs a change", body: problem, tone: "text-ui-danger", testId: "zone-problem" }
            : draft.name.trim() === ""
              ? { title: "Name this zone", body: "The name appears on alerts and incidents.", tone: "text-ui-accent", testId: "zone-hint" }
              : { title: "Precise, reversible changes", body: "Tab selects a point. Arrow keys move 1 px; Shift + arrow moves 10 px. Delete removes it.", tone: "text-ui-accent", testId: "zone-hint" };

  return (
    <div className="p-4 pb-6 sm:p-7">
      <p className="text-xs text-ui-muted max-xl:hidden">
        Workspace / <Link href="/zones" className="hover:text-ui-text">Zones</Link> / {camera.name}
      </p>
      <Link href="/zones" className="-ml-2 -mt-2 inline-flex h-11 items-center gap-1 rounded-md px-2 text-[13px] font-medium hover:text-ui-accent xl:hidden">
        <ChevronLeft size={16} strokeWidth={1.7} /> Zones
      </Link>
      <div className="mt-1 flex items-start justify-between gap-4 xl:mt-3">
        <div className="min-w-0">
          <h1 className="truncate text-[26px] font-semibold leading-[34px] sm:text-[28px]">
            <span className="max-xl:hidden">Zone editor</span>
            <span className="xl:hidden">{camera.name}</span>
          </h1>
          <p className="mt-1.5 text-[13px] leading-5 text-ui-muted">
            <span className="max-xl:hidden">Define where restricted entry detection applies.</span>
            <span className="xl:hidden">{camera.code} · {camera.area} · Frozen reference</span>
          </p>
        </div>
        <Link href="/zones" className={`${quietButton} shrink-0`}>
          <span className="max-xl:hidden">Choose camera</span>
          <span className="xl:hidden">Change</span>
        </Link>
      </div>

      <form onSubmit={save} className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px] xl:items-start" data-testid="zone-form" aria-label="Zone editor">
        <div className="min-w-0">
          <section aria-label="Camera picture" className="overflow-hidden rounded-[10px] border border-ui-line bg-ui-side">
            <div className="flex min-h-[60px] flex-wrap items-center justify-between gap-3 px-[15px] py-2 xl:min-h-[82px] xl:px-[19px]">
              <div className="max-xl:hidden">
                <h2 className="text-[17px] font-semibold leading-[21px]">{camera.name}</h2>
                <p className="mt-[7px] text-xs leading-[15px] text-ui-muted">
                  {camera.code} · {camera.area}
                </p>
              </div>
              <p className="text-xs font-semibold text-ui-accent xl:hidden">{editing ? (draft?.drawing ? "DRAW BOUNDARY" : "EDIT POINTS") : mode === "preview" ? "PREVIEW" : "SAVED BOUNDARY"}</p>
              <div className="flex items-center gap-2">
                <p className="flex h-9 items-center rounded-md bg-ui-panel px-3.5 text-xs font-medium tabular-nums text-ui-accent" role="status">
                  {still ? `Frame locked · ${clockPKT(still.capturedAt)}` : stillState.phase === "loading" ? "Loading image…" : "No frame received"}
                </p>
                {still && (
                  <button type="button" onClick={() => void refresh()} aria-label="Use a newer image" title="Use a newer image" className={`${quietButton} size-9! px-0! max-sm:size-11!`}>
                    <RefreshCw size={15} strokeWidth={1.7} />
                  </button>
                )}
              </div>
            </div>
            <p className="flex h-9 items-center justify-between gap-4 bg-ui-page px-[15px] text-xs font-medium uppercase">
              <span className="truncate">{camera.code} / {camera.name}</span>
              {still && <span className="shrink-0 font-normal text-ui-muted max-sm:hidden">Frozen reference · {dayPKT(still.capturedAt)}</span>}
            </p>
            <div className="relative">
              <ZoneCanvas
                image={still?.url ?? null}
                width={size.width}
                height={size.height}
                others={still ? list.filter((z) => z.zone_id !== draft?.base?.zone_id) : []}
                onSelectZone={view}
                points={still ? (draft?.points ?? null) : null}
                label={`${draft?.name.trim() || "New zone"} · Restricted`}
                drawing={draft?.drawing ?? false}
                invalid={!!problem}
                enabled={draft?.enabled ?? true}
                readOnly={shapeLocked}
                selected={selected}
                onSelect={setSelected}
                onChange={(points) => change({ points })}
                onCheckpoint={checkpoint}
                onFinish={finish}
                onRemove={removePoint}
              />
              {!still && (
                <div className="dark absolute inset-0 flex items-center justify-center overflow-auto text-ui-text">
                  {stillState.phase === "loading" ? (
                    <p className="flex items-center gap-2.5 text-[13px] text-ui-muted" role="status">
                      <Loader size={18} className="animate-spin" /> Loading camera image…
                    </p>
                  ) : (
                    <StatePanel
                      compact
                      testId="zone-no-image"
                      icon={<VideoOff size={32} strokeWidth={1.2} />}
                      title="No camera image available"
                      body={
                        liveOnly
                          ? `Start monitoring ${camera.name} on its phone or on the dashboard. The picture to draw on arrives once people detection is running on it.`
                          : `${camera.name} · ${camera.code} is offline. Reconnect the camera before creating or editing a boundary.`
                      }
                      action={
                        <button type="button" onClick={() => void refresh()} className={quietButton}>
                          Retry connection
                        </button>
                      }
                    />
                  )}
                </div>
              )}
            </div>
            <p className="bg-ui-page px-[15px] py-2 text-[11px] leading-[14px] text-ui-muted">
              {!still ? (
                "No reference frame. Editing stays disabled until this camera reconnects."
              ) : still.ageSeconds > OLD_STILL_SECONDS ? (
                <span className="text-ui-warn">This image is old. Check that the camera has not moved before you save.</span>
              ) : (
                `${still.width} × ${still.height} px · Original aspect ratio`
              )}
            </p>
            {still && <p className="px-[19px] py-4 text-xs leading-[18px] text-ui-muted max-xl:hidden">Frozen for precision. Live monitoring continues in the dashboard.</p>}
          </section>
          <p className="mt-5 text-xs leading-[18px] text-ui-muted max-xl:hidden">Points stay attached to this camera, at every zoom level.</p>
        </div>

        <div className="min-w-0 space-y-5">
          <section className="rounded-[10px] border border-ui-line bg-ui-side p-[19px]" aria-label="Zone details">
            <h2 className="text-lg font-semibold leading-[26px]">Zone details</h2>
            {status && (
              <p className={`mt-3 flex h-8 items-center rounded bg-ui-panel px-3 text-xs font-semibold ${status.tone}`} role="status" data-testid="zone-status">
                {status.text}
              </p>
            )}

            {!draft ? (
              zones.state.phase === "loading" ? (
                <p className="mt-5 flex items-center gap-2.5 text-[13px] text-ui-muted" role="status">
                  <Loader size={16} className="animate-spin" /> Loading zones…
                </p>
              ) : zones.state.phase === "error" ? (
                <StatePanel
                  compact
                  icon={<TriangleAlert size={22} strokeWidth={1.4} />}
                  title="Zones couldn’t load"
                  body={zones.state.message}
                  action={
                    <button type="button" onClick={() => void zones.reload()} className={quietButton}>
                      Try again
                    </button>
                  }
                />
              ) : (
                <div data-testid="zones-empty">
                  <h3 className="mt-5 text-sm font-semibold">No zone configured</h3>
                  <p className="mt-2 text-[13px] leading-5 text-ui-muted">
                    {canEdit ? "Draw a boundary around an area people must not enter. This camera raises alerts only for its zones." : "Ask a supervisor to add a restricted zone for this camera."}
                  </p>
                  {canEdit && (
                    <button type="button" onClick={startNew} disabled={!still} className={`${solidButton} mt-5 w-full`} data-testid="new-zone">
                      Draw first zone <ArrowRight size={16} />
                    </button>
                  )}
                </div>
              )
            ) : (
              <>
                <label htmlFor="zone-name" className="mt-5 block text-xs text-ui-muted">
                  Zone name
                </label>
                <input
                  ref={nameInput}
                  id="zone-name"
                  value={draft.name}
                  onChange={(e) => change({ name: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                  maxLength={NAME_MAX}
                  readOnly={!editing}
                  placeholder="For example: Loading bay"
                  autoComplete="off"
                  className="mt-2 h-11 w-full rounded-md border border-ui-line bg-ui-panel px-3 text-base placeholder:text-ui-muted read-only:border-transparent sm:text-sm"
                />
                <Switch
                  label="Restricted area"
                  hint={draft.enabled ? "Alert when a person enters this boundary" : "Alerts are off for this boundary"}
                  on={draft.enabled}
                  disabled={!editing}
                  onChange={(enabled) => change({ enabled })}
                  testId="zone-alerts"
                />

                <div className="mt-5 border-t border-ui-line pt-5">
                  <h3 className="whitespace-pre-wrap break-words text-sm font-semibold leading-5">{step!.title}</h3>
                  <p className="mt-2 text-[13px] leading-[19px] text-ui-muted">{step!.body}</p>
                </div>

                {editing && still && (
                  <div className="mt-5 grid grid-cols-2 gap-3">
                    <button type="button" onClick={undo} disabled={!history.length} className={`${quietButton}`}>
                      Undo
                    </button>
                    <button
                      type="button"
                      onClick={() => selected !== null && removePoint(selected)}
                      disabled={selected === null || (!draft.drawing && placed <= MIN_POINTS)}
                      className={`${quietButton} whitespace-nowrap`}
                    >
                      Remove point
                    </button>
                  </div>
                )}
                <p className="mt-4 text-xs font-medium text-ui-accent" aria-live="polite" data-testid="zone-points">
                  {draft.drawing ? `${placed} ${placed === 1 ? "point" : "points"} placed` : `${placed} points · Polygon closed`}
                </p>
                {editing && still && (
                  <button type="button" onClick={draft.drawing && !placed ? rectangle : redraw} className={`${quietButton} mt-4 w-full`}>
                    {draft.drawing && !placed ? "Start from a rectangle" : "Redraw boundary"}
                  </button>
                )}
              </>
            )}

            {hint && (
              <div className="mt-4 min-h-[92px] rounded-md bg-ui-panel p-3.5" role={error ? "alert" : "status"} data-testid={hint.testId}>
                <p className={`text-[13px] font-semibold leading-[18px] ${hint.tone}`}>{hint.title}</p>
                <p className="mt-1.5 text-xs leading-[17px] text-ui-muted">{hint.body}</p>
                {error?.conflict && (
                  <button type="button" onClick={() => void loadLatest()} className="mt-2 h-11 text-xs font-semibold text-ui-accent underline underline-offset-2">
                    Load latest version
                  </button>
                )}
              </div>
            )}

            {draft && (
              <div className="mt-5 grid grid-cols-2 gap-3 max-xl:sticky max-xl:bottom-0 max-xl:z-10 max-xl:-mx-[19px] max-xl:-mb-[19px] max-xl:rounded-b-[10px] max-xl:bg-ui-side max-xl:px-[19px] max-xl:py-3">
                {mode === "view" ? (
                  <Link href="/dashboard" className={`${quietButton}`}>
                    Dashboard
                  </Link>
                ) : (
                  <button type="button" onClick={mode === "preview" ? () => setMode("edit") : cancel} className={`${quietButton}`}>
                    {mode === "preview" ? "Back" : "Cancel"}
                  </button>
                )}
                {!canEdit ? null : mode === "view" ? (
                  <button key="edit" type="button" onClick={() => show(draft, "edit")} data-testid="edit-zone" className={primary}>
                    Edit boundary <ArrowRight size={16} />
                  </button>
                ) : mode === "preview" ? (
                  <button key="save" type="submit" disabled={!canSave} data-testid="save-zone" className={primary}>
                    {busy ? "Saving…" : error ? "Retry save" : "Save zone"} <ArrowRight size={16} />
                  </button>
                ) : draft.drawing ? (
                  <button key="close" type="button" onClick={finish} disabled={placed < MIN_POINTS} data-testid="close-polygon" className={primary}>
                    Close polygon <ArrowRight size={16} />
                  </button>
                ) : (
                  <button key="preview" type="button" onClick={() => setMode("preview")} disabled={!canSave} data-testid="preview-zone" className={primary}>
                    Preview <ArrowRight size={16} />
                  </button>
                )}
              </div>
            )}
          </section>

          {list.length > 0 && (
            <section className="rounded-[10px] border border-ui-line bg-ui-side p-[19px]" aria-label="Zones on this camera">
              <div className="flex min-h-9 items-center justify-between gap-3">
                <h2 className="text-[15px] font-semibold">Zones on this camera</h2>
                {canEdit && mode === "view" && (
                  <button type="button" onClick={startNew} disabled={!still} data-testid="new-zone" className={`${quietButton} h-9! gap-1.5! px-3! text-xs! max-sm:h-11!`}>
                    <Plus size={14} /> New zone
                  </button>
                )}
              </div>
              <ul className="mt-3 space-y-2">
                {list.map((z) => {
                  const current = draft?.base?.zone_id === z.zone_id;
                  // From the zones reported with each analysed frame, not from what was saved here.
                  const applied = detection.active && detection.zones.some((d) => d.id === z.zone_id);
                  return (
                    <li key={z.zone_id}>
                      <button
                        type="button"
                        data-testid="zone-row"
                        aria-current={current || undefined}
                        onClick={() => !current && view(z)}
                        className={`flex min-h-[52px] w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors ${current ? "bg-ui-active" : "bg-ui-panel hover:bg-ui-control"}`}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium leading-4">{z.name}</span>
                          <span className="mt-1 block text-xs leading-4 text-ui-muted">
                            {!z.enabled ? "Alerts off" : applied ? "Being monitored" : detection.active ? "Applying…" : liveOnly ? "Applies while this camera is monitored · see the dashboard" : "Not monitored right now"}
                          </span>
                        </span>
                        <span className={`shrink-0 text-[11px] font-semibold ${z.enabled ? "text-ui-ok" : "text-ui-muted"}`}>{z.enabled ? "ACTIVE" : "OFF"}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <button type="button" onClick={openHelp} className="flex h-11 w-full items-center justify-center text-[13px] font-medium hover:text-ui-accent max-xl:hidden">
            Keyboard &amp; accessibility
          </button>
        </div>
      </form>

      <ConfirmDialog
        open={!!leaving}
        title="Discard your changes?"
        body="This boundary has changes that haven’t been saved."
        cancel="Keep editing"
        confirm="Discard"
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          const go = leaving?.go;
          setLeaving(null);
          go?.();
        }}
      />
    </div>
  );
}

const primary =
  "inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-md bg-ui-solid px-3.5 text-[13px] font-semibold text-ui-on-solid transition-[filter] hover:brightness-110 disabled:pointer-events-none disabled:opacity-45";
