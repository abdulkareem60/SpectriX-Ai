"use client";

import Link from "next/link";
import { useState } from "react";
import { Loader, RefreshCw, Undo2, VideoOff } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { card, cardTitle } from "../insights/InsightsControls";
import Select from "../Select";
import StatePanel, { quietButton, solidButton } from "../StatePanel";
import Switch from "../Switch";
import { useCameraStill } from "../zones/useCameraStill";
import { useZones } from "../zones/useZones";
import ZoneCanvas from "../zones/ZoneCanvas";
import { savePilot } from "@/lib/api";
import { cameraName, MONITORED_CAMERA } from "@/lib/cameras";
import { LIVE_CAMERAS } from "@/lib/liveControl";
import { peopleError } from "@/lib/people";
import { polygonProblem } from "@/lib/polygon";
import type { Pilot } from "@/types/people";
import type { ZonePoint } from "@/types/zone";

const SPOT_MAX = 12; // API limit
const CAMERAS = [...(MONITORED_CAMERA ? [MONITORED_CAMERA] : []), ...LIVE_CAMERAS.filter((c) => c.id !== MONITORED_CAMERA?.id)];

/** One camera, one zone and the check-in spot: where a person stands alone and shows their card before walking in. */
export default function PilotSetup({ pilot, onSaved, onClose }: { pilot: Pilot | null; onSaved: (p: Pilot) => void; onClose?: () => void }) {
  const [cameraId, setCameraId] = useState(pilot?.camera_id ?? CAMERAS[0]?.id ?? "");
  return (
    <section className={`${card} mt-6 p-4 sm:p-5`} aria-labelledby="pilot-setup" data-testid="pilot-setup">
      <h2 id="pilot-setup" className={cardTitle}>Check-in point</h2>
      <p className="mt-1.5 max-w-2xl text-[13px] leading-5 text-ui-muted">
        The pilot covers one camera and one zone. Mark the spot, outside the zone, where one person at a time stands and holds their card up to the camera.
      </p>
      <SetupForm key={cameraId} cameraId={cameraId} onCamera={setCameraId} pilot={pilot?.camera_id === cameraId ? pilot : null} onSaved={onSaved} onClose={onClose} />
    </section>
  );
}

function SetupForm({ cameraId, onCamera, pilot, onSaved, onClose }: { cameraId: string; onCamera: (id: string) => void; pilot: Pilot | null; onSaved: (p: Pilot) => void; onClose?: () => void }) {
  const { getToken } = useAuth();
  const zones = useZones(cameraId);
  const { state: stillState, refresh } = useCameraStill(cameraId);
  const [zoneId, setZoneId] = useState(pilot?.zone_id ?? "");
  const [points, setPoints] = useState<ZonePoint[]>(pilot?.spot ?? []);
  const [drawing, setDrawing] = useState(!pilot);
  const [history, setHistory] = useState<{ points: ZonePoint[]; drawing: boolean }[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [enabled, setEnabled] = useState(pilot?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const list = zones.state.phase === "ready" ? zones.state.zones : [];
  const zone = list.find((z) => z.zone_id === zoneId) ?? list[0];
  const still = stillState.phase === "ready" ? stillState.still : null;
  const size = still ?? zone?.reference_frame ?? { width: 1280, height: 720 };
  const problem = drawing ? "Draw the check-in spot and close it." : points.length > SPOT_MAX ? `The spot can have at most ${SPOT_MAX} points.` : polygonProblem(points)?.replace("zone", "spot") ?? null;

  const checkpoint = () => setHistory((h) => [...h.slice(-49), { points, drawing }]);
  const undo = () => {
    const last = history.at(-1);
    if (!last) return;
    setPoints(last.points);
    setDrawing(last.drawing);
    setSelected(null);
    setHistory(history.slice(0, -1));
  };
  const save = async () => {
    if (!zone) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await savePilot(await getToken(), { camera_id: cameraId, zone_id: zone.zone_id, spot: points, enabled }));
    } catch (e) {
      setError(`The check-in point wasn’t saved. ${peopleError(e)}`);
      setBusy(false);
    }
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-3">
        <Select label="Camera" value={cameraId} onChange={onCamera} className="min-w-0 max-w-[260px] flex-1">
          {CAMERAS.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        {zone && (
          <Select label="Zone" value={zone.zone_id} onChange={setZoneId} className="min-w-0 max-w-[260px] flex-1">
            {list.map((z) => <option key={z.zone_id} value={z.zone_id}>{z.name}</option>)}
          </Select>
        )}
      </div>

      {zones.state.phase === "loading" ? (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-ui-muted"><Loader size={16} className="animate-spin" /> Loading zones…</p>
      ) : zones.state.phase === "error" ? (
        <p className="mt-4 text-[13px] text-ui-danger-text" role="alert">{zones.state.message}</p>
      ) : !zone ? (
        <p className="mt-4 text-[13px] leading-5 text-ui-muted">
          {cameraName(cameraId)} has no restricted zone in this browser yet. <Link href={`/zones?camera=${cameraId}`} className="text-ui-accent underline underline-offset-2">Draw the zone</Link> first.
        </p>
      ) : (
        <>
          <div className="mt-4 max-w-[860px] overflow-hidden rounded-lg">
            {still ? (
              <ZoneCanvas
                image={still.url}
                width={size.width}
                height={size.height}
                others={[zone]}
                onSelectZone={() => undefined}
                points={points}
                label="Check-in spot"
                drawing={drawing}
                invalid={!drawing && !!problem}
                enabled
                readOnly={busy}
                selected={selected}
                onSelect={setSelected}
                onChange={setPoints}
                onCheckpoint={checkpoint}
                onFinish={() => {
                  checkpoint();
                  setDrawing(false);
                }}
                onRemove={(i) => {
                  checkpoint();
                  setPoints(points.filter((_, n) => n !== i));
                  setSelected(null);
                }}
              />
            ) : (
              <div className="flex min-h-[260px] items-center justify-center bg-ui-control">
                {stillState.phase === "loading" ? (
                  <Loader className="animate-spin text-ui-muted" aria-label="Loading the camera picture" />
                ) : (
                  <StatePanel icon={<VideoOff size={28} strokeWidth={1.4} />} title="No camera picture yet" body={stillState.phase === "error" ? stillState.message : "Start monitoring with this camera shared, then refresh the picture."} />
                )}
              </div>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2.5">
            <button type="button" onClick={undo} disabled={!history.length} className={quietButton}><Undo2 size={15} /> Undo</button>
            <button
              type="button"
              onClick={() => {
                checkpoint();
                setPoints([]);
                setDrawing(true);
              }}
              disabled={!points.length || !still}
              className={quietButton}
            >
              Draw again
            </button>
            <button type="button" onClick={() => void refresh()} className={quietButton}><RefreshCw size={15} /> New picture</button>
          </div>
          <div className="max-w-[860px]">
            <Switch label="Check-in is on" hint="When off, cards aren’t read and every entry shows Not confirmed. Alerts continue either way." on={enabled} onChange={setEnabled} />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void save()} disabled={busy || !!problem} className={solidButton} data-testid="save-pilot">
              {busy ? "Saving…" : "Save check-in point"}
            </button>
            {onClose && <button type="button" onClick={onClose} className={quietButton}>Cancel</button>}
            <p className="text-xs text-ui-muted" aria-live="polite">{problem}</p>
          </div>
        </>
      )}
      {error && <p role="alert" className="mt-3 text-xs text-ui-danger-text">{error}</p>}
    </div>
  );
}
