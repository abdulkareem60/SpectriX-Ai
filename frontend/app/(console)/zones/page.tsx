"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Camera, Check, Plus, Square, Trash2, Undo2 } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { useConsoleData } from "@/components/console/ConsoleData";
import { useCameraStill } from "@/components/zones/useCameraStill";
import { useZones } from "@/components/zones/useZones";
import ZoneCanvas from "@/components/zones/ZoneCanvas";
import { ApiError, saveZone } from "@/lib/api";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { MAX_POINTS, MIN_POINTS, polygonArea, polygonProblem, zoneIdFrom } from "@/lib/polygon";
import { clockPKT, dayPKT } from "@/lib/time";
import { useDetectionStatus } from "@/lib/useDetectionStatus";
import type { Zone, ZonePoint } from "@/types/zone";

// Shown as a hint only: the API decides (ZONE_EDITOR_ROLES, default supervisor and admin).
const EDITOR_ROLES = ["supervisor", "admin"];
const OLD_STILL_SECONDS = 60;
const NAME_MAX = 80;
const DISCARD = "Discard your unsaved zone changes?";

const button =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md bg-ui-panel px-3.5 text-xs font-medium transition-colors hover:bg-ui-control disabled:pointer-events-none disabled:opacity-45 sm:h-9";
const panel = "rounded-xl border border-ui-line bg-ui-side p-5";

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

export default function ZonesPage() {
  const { state: auth } = useAuth();
  if (auth.status === "loading") return <Message title="Loading…" />;
  if (auth.status === "config-error") return <Message title="The dashboard is not configured" body={auth.problems.join(" ")} />;
  if (auth.status === "signed-out") {
    return (
      <Message title="Sign in required" body="Sign in with an operator account to see zones.">
        <Link href="/login" className="mt-4 inline-flex h-10 items-center rounded-md bg-ui-solid px-4 text-xs font-semibold text-ui-on-solid">
          Sign in
        </Link>
      </Message>
    );
  }
  if (!PREVIEW_CAMERA_ID) return <Message title="No camera set" body="Set NEXT_PUBLIC_PREVIEW_CAMERA_ID to the worker's camera ID to draw its zones." />;
  return <ZoneEditor cameraId={PREVIEW_CAMERA_ID} canEdit={EDITOR_ROLES.includes(auth.role ?? "")} />;
}

function Message({ title, body, children }: { title: string; body?: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center">
      <h1 className="text-lg font-semibold">{title}</h1>
      {body && <p className="mt-2 max-w-md text-xs leading-5 text-ui-muted">{body}</p>}
      {children}
    </div>
  );
}

function ZoneEditor({ cameraId, canEdit }: { cameraId: string; canEdit: boolean }) {
  const { getToken } = useAuth();
  const { live } = useConsoleData();
  const detection = useDetectionStatus(live, cameraId);
  const zones = useZones(cameraId);
  const { state: stillState, refresh } = useCameraStill(cameraId);
  const still = stillState.phase === "ready" ? stillState.still : null;

  const [draft, setDraft] = useState<Draft | null>(null);
  const [history, setHistory] = useState<Shape[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; conflict: boolean } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  const list = zones.state.phase === "ready" ? zones.state.zones : [];
  const dirty = isDirty(draft);
  const problem = draft ? (draft.drawing && draft.points.length >= MIN_POINTS ? "Finish the shape: click the first corner again." : polygonProblem(draft.points)) : null;
  const pointsChanged = !!draft && !(draft.base && samePoints(draft.points, draft.base.points));
  // Corners can be moved only over a picture. Name and alerts can still be changed without one.
  const shapeLocked = !canEdit || !still;
  const aspect = still ? still.width / still.height : list[0] ? list[0].reference_frame.width / list[0].reference_frame.height : 16 / 9;

  // ---------------------------------------------------------------- leaving with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    const onLink = (e: MouseEvent) => {
      const link = (e.target as HTMLElement).closest?.("a[href]");
      if (link && !e.ctrlKey && !e.metaKey && !window.confirm(DISCARD)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onLink, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onLink, true);
    };
  }, [dirty]);

  // ---------------------------------------------------------------- editing
  const open = (next: Draft | null, keepDirty = false) => {
    if (!keepDirty && dirty && !window.confirm(DISCARD)) return;
    setDraft(next);
    setHistory([]);
    setSelected(null);
    setError(null);
    setSaved(null);
  };
  const edit = (zone: Zone, keepDirty = false) => open({ base: zone, name: zone.name, enabled: zone.enabled, points: zone.points, drawing: false }, keepDirty);
  const startNew = () => open({ base: null, name: "", enabled: true, points: [], drawing: true });

  const change = (patch: Partial<Draft>) => {
    setDraft((d) => d && { ...d, ...patch });
    setError(null);
  };
  const checkpoint = () => draft && setHistory((h) => [...h.slice(-49), { points: draft.points, drawing: draft.drawing }]);
  const undo = () => {
    const last = history.at(-1);
    if (!last) return;
    change(last);
    setHistory(history.slice(0, -1));
    setSelected(null);
  };
  const removeCorner = (index: number) => {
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
      const size = analysed && Math.abs(analysed.width / analysed.height - still.width / still.height) < 0.01 ? analysed : still;
      frame = { width: size.width, height: size.height, captured_at: still.capturedAt };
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
      edit(zone, true);
      setSaved(`Saved as version ${zone.version}.`);
    } catch (err) {
      const conflict = err instanceof ApiError && err.code === "version_conflict";
      setError({
        conflict,
        message: conflict
          ? "Someone else saved this zone while you were editing. Nothing was overwritten. Load the latest version, then make your change again."
          : err instanceof ApiError
            ? err.message
            : "Could not save the zone. Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  const loadLatest = async () => {
    const fresh = await zones.reload();
    const zone = fresh?.find((z) => z.zone_id === (draft?.base?.zone_id ?? zoneIdFrom(draft?.name ?? "", [])));
    if (zone) edit(zone, true);
    else if (fresh) open(null, true);
  };

  const canSave = !!draft && canEdit && dirty && !problem && draft.name.trim() !== "" && !busy && (!pointsChanged || !!still);

  return (
    <div className="p-4 sm:p-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold leading-[34px] sm:text-[28px]">Restricted zones</h1>
          <p className="mt-2 text-[13px] leading-5 text-ui-muted">
            {cameraId} · an alert is raised when a person’s feet enter a zone
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={startNew}
            disabled={!still || zones.state.phase !== "ready"}
            className="inline-flex h-11 items-center gap-2 rounded-md bg-ui-solid px-4 text-[13px] font-semibold text-ui-on-solid transition-[filter] hover:brightness-110 disabled:opacity-45"
          >
            <Plus size={16} /> New zone
          </button>
        )}
      </div>

      <div className="mt-6 flex flex-col gap-6 xl:flex-row xl:items-start">
        <section aria-label="Camera picture" className="min-w-0 flex-1">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {draft && canEdit && (
              <>
                {draft.points.length === 0 ? (
                  <button type="button" onClick={rectangle} disabled={shapeLocked} className={button}>
                    <Square size={15} strokeWidth={1.7} className="text-ui-muted" /> Start from a rectangle
                  </button>
                ) : (
                  draft.drawing && (
                    <button type="button" onClick={finish} disabled={draft.points.length < MIN_POINTS} className={button}>
                      <Check size={15} strokeWidth={1.7} className="text-ui-muted" /> Finish shape
                    </button>
                  )
                )}
                <button type="button" onClick={undo} disabled={!history.length} className={button}>
                  <Undo2 size={15} strokeWidth={1.7} className="text-ui-muted" /> Undo
                </button>
                <button
                  type="button"
                  onClick={() => selected !== null && removeCorner(selected)}
                  disabled={shapeLocked || selected === null || (!draft.drawing && draft.points.length <= MIN_POINTS)}
                  className={button}
                >
                  <Trash2 size={15} strokeWidth={1.7} className="text-ui-muted" /> Remove corner{selected !== null ? ` ${selected + 1}` : ""}
                </button>
              </>
            )}
            <button type="button" onClick={() => void refresh()} className={`${button} sm:ml-auto`}>
              <Camera size={15} strokeWidth={1.7} className="text-ui-muted" /> New picture
            </button>
          </div>

          <div className="relative">
            <ZoneCanvas
              image={still?.url ?? null}
              aspect={aspect}
              others={list.filter((z) => z.zone_id !== draft?.base?.zone_id)}
              onSelectZone={(z) => edit(z)}
              points={draft?.points ?? null}
              drawing={draft?.drawing ?? false}
              invalid={!!problem}
              enabled={draft?.enabled ?? true}
              readOnly={shapeLocked}
              selected={selected}
              onSelect={setSelected}
              onChange={(points) => change({ points })}
              onCheckpoint={checkpoint}
              onFinish={finish}
              onRemove={removeCorner}
            />
            {!still && (
              <div className="dark pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
                <p className="rounded bg-[#0b131d]/85 px-3 py-2 text-xs leading-5 text-ui-text" role="status">
                  {stillState.phase === "loading"
                    ? "Loading the camera picture…"
                    : stillState.phase === "waiting"
                      ? "No camera picture yet. Start the worker with its preview turned on, then choose New picture."
                      : stillState.phase === "error"
                        ? stillState.message
                        : ""}
                </p>
              </div>
            )}
          </div>

          <p className="mt-3 text-[11px] leading-4 text-ui-muted">
            {still && (
              <span className={still.ageSeconds > OLD_STILL_SECONDS ? "text-ui-warn" : ""}>
                Still picture from {dayPKT(still.capturedAt)}, {clockPKT(still.capturedAt)} PKT
                {still.ageSeconds > OLD_STILL_SECONDS ? ". It is old: check that the camera has not moved. " : " · not live video. "}
              </span>
            )}
            {draft && canEdit && still && (
              <>
                {draft.drawing
                  ? `Click around the area to add corners (${draft.points.length} of ${MAX_POINTS} at most), then click the first corner to finish.`
                  : "Drag a corner to move it, or focus it and use the arrow keys (Shift for bigger steps). Small dots add a corner. Delete removes one."}
              </>
            )}
          </p>
        </section>

        <aside className="w-full shrink-0 space-y-5 xl:w-[340px]">
          {draft && (
            <form onSubmit={save} className={panel} data-testid="zone-form" aria-label={draft.base ? "Edit zone" : "New zone"}>
              <h2 className="text-[17px] font-semibold leading-[21px]">{draft.base ? "Edit zone" : "New zone"}</h2>
              <label htmlFor="zone-name" className="mt-5 block text-xs text-ui-muted">
                Name
              </label>
              <input
                ref={nameInput}
                id="zone-name"
                value={draft.name}
                onChange={(e) => change({ name: e.target.value })}
                maxLength={NAME_MAX}
                readOnly={!canEdit}
                placeholder="For example: Loading dock"
                autoComplete="off"
                className="mt-2 h-11 w-full rounded-md bg-ui-control px-3 text-base placeholder:text-ui-muted sm:text-[13px]"
              />
              <label className="mt-4 flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md bg-ui-control px-3 py-2 text-xs font-medium">
                <span>
                  Alerts
                  <span className="mt-0.5 block text-[11px] font-normal text-ui-muted">{draft.enabled ? "On: entering this zone raises an alert" : "Off: this zone never alerts"}</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={draft.enabled}
                  disabled={!canEdit}
                  onChange={(e) => change({ enabled: e.target.checked })}
                  className="peer sr-only"
                />
                <span
                  aria-hidden
                  className="relative h-5 w-9 shrink-0 rounded-full bg-ui-dim transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-4 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-ui-ok peer-checked:after:translate-x-4 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ui-accent peer-disabled:opacity-60"
                />
              </label>
              <dl className="mt-5 grid grid-cols-[96px_1fr] gap-y-3 border-t border-ui-line pt-4 text-xs">
                <dt className="text-ui-muted">Zone ID</dt>
                <dd className="break-all font-medium">{draft.base?.zone_id ?? (draft.name.trim() ? zoneIdFrom(draft.name, list.map((z) => z.zone_id)) : "From the name")}</dd>
                <dt className="text-ui-muted">Version</dt>
                <dd className="font-medium">{draft.base?.version ?? "Not saved yet"}</dd>
                <dt className="text-ui-muted">Corners</dt>
                <dd className="font-medium">
                  {draft.points.length}
                  {!draft.drawing && ` · ${(polygonArea(draft.points) * 100).toFixed(1)}% of the picture`}
                </dd>
              </dl>

              <div aria-live="polite" className="text-[11px] leading-4">
                {canEdit && problem && draft.points.length > 0 && <p className="mt-4 rounded-md bg-ui-warn-bg px-3 py-2 text-ui-warn" data-testid="zone-problem">{problem}</p>}
                {error && (
                  <div className="mt-4 rounded-md bg-ui-danger-bg px-3 py-2 text-ui-danger-text" role="alert" data-testid="zone-error">
                    {error.message}
                    {error.conflict && (
                      <button type="button" onClick={() => void loadLatest()} className="mt-2 block font-semibold underline underline-offset-2">
                        Load latest version
                      </button>
                    )}
                  </div>
                )}
                {saved && !dirty && (
                  <p className="mt-4 rounded-md bg-ui-ok-bg px-3 py-2 text-ui-ok" data-testid="zone-saved">
                    {saved} A worker that reads its zones from the API picks it up at its next check.
                  </p>
                )}
              </div>

              <div className="mt-5 flex gap-2">
                <button type="button" onClick={() => open(null)} className="h-11 flex-1 rounded-md bg-ui-control px-3 text-[13px] font-medium transition-colors hover:bg-ui-control-hover">
                  {dirty ? "Cancel" : "Close"}
                </button>
                {canEdit && (
                  <button
                    type="submit"
                    disabled={!canSave}
                    data-testid="save-zone"
                    className="h-11 flex-1 rounded-md bg-ui-solid px-3 text-[13px] font-semibold text-ui-on-solid transition-[filter] hover:brightness-110 disabled:opacity-45"
                  >
                    {busy ? "Saving…" : "Save zone"}
                  </button>
                )}
              </div>
            </form>
          )}

          <section className={panel} aria-label="Zones on this camera">
            <h2 className="text-[17px] font-semibold leading-[21px]">Zones</h2>
            <p className="mt-[7px] text-[11px] leading-4 text-ui-muted">
              {canEdit ? "Choose a zone to edit it. Zones are switched off, not deleted, so old incidents stay readable." : "Only supervisors and admins can change zones."}
            </p>
            {zones.state.phase === "loading" ? (
              <p className="mt-5 text-xs text-ui-muted" role="status">Loading zones…</p>
            ) : zones.state.phase === "error" ? (
              <div className="mt-5" role="alert">
                <p className="text-xs leading-5 text-ui-danger">{zones.state.message}</p>
                <button type="button" onClick={() => void zones.reload()} className="mt-3 h-10 rounded-md bg-ui-control px-4 text-xs font-medium hover:bg-ui-control-hover">
                  Retry
                </button>
              </div>
            ) : list.length === 0 ? (
              <p className="mt-5 text-xs leading-5 text-ui-muted" data-testid="zones-empty">
                No zones saved for this camera yet.
              </p>
            ) : (
              <ul className="mt-4 space-y-2">
                {list.map((z) => {
                  const current = draft?.base?.zone_id === z.zone_id;
                  const watched = detection.zones.some((d) => d.id === z.zone_id);
                  return (
                    <li key={z.zone_id}>
                      <button
                        type="button"
                        data-testid="zone-row"
                        aria-current={current || undefined}
                        onClick={() => !current && edit(z)}
                        className={`w-full rounded-md px-3 py-2.5 text-left transition-colors ${current ? "bg-ui-active" : "bg-ui-panel hover:bg-ui-control"}`}
                      >
                        <span className="flex items-center justify-between gap-3">
                          <span className="truncate text-[13px] font-medium">{z.name}</span>
                          <span className={`shrink-0 rounded px-2 py-1 text-[10px] font-semibold leading-3 ${z.enabled ? "bg-ui-ok-bg text-ui-ok" : "bg-ui-control text-ui-muted"}`}>
                            {z.enabled ? "ON" : "OFF"}
                          </span>
                        </span>
                        <span className="mt-1.5 block truncate text-[11px] text-ui-muted">
                          {z.zone_id} · v{z.version}
                          {/* From the zones the worker sends with each analysed frame, not from what was saved here. */}
                          {detection.active && z.enabled && (watched ? " · watched by the worker" : " · not applied by the worker yet")}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
