"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { useConsoleData } from "../console/ConsoleData";
import { solidButton } from "../StatePanel";
import DrillChecks from "./DrillChecks";
import { useResponseData } from "./ResponseData";
import { listIncidents, startDrill, toApiError } from "@/lib/api";
import { cameraName, MONITORED_CAMERA } from "@/lib/cameras";
import { awaitingReceipt, CHECKS, drillVerdict, PROOF_HOURS } from "@/lib/response";
import { clockPKT, dayPKT, useNow } from "@/lib/time";
import type { Incident } from "@/types/incident";

/** "Would anyone know?" answered by a test, not by a green light. Shows the newest drill of a camera and starts one. */
export default function ProofCard() {
  const { getToken } = useAuth();
  const { live } = useConsoleData();
  const { cameras } = useResponseData();
  const now = useNow();
  const camera = cameras?.[0]?.camera_id ?? MONITORED_CAMERA?.id;
  const [latest, setDrill] = useState<Incident | null>(null);
  const drill = latest && now ? awaitingReceipt(latest, now) : latest;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const read = useCallback(async () => {
    if (!camera) return;
    const { items } = await listIncidents(await getToken(), { event_type: "drill", limit: 25 });
    setDrill(items.find((i) => i.camera_id === camera) ?? null); // filtered here: both filters at once would need another database index
  }, [camera, getToken]);
  const running = !!drill && !drill.resolved_at;
  useEffect(() => {
    queueMicrotask(() => void read().catch(() => undefined));
    const off = live?.onIncident((p) => p.incident.event_type === "drill" && p.incident.camera_id === camera && setDrill(p.incident));
    const poll = running ? setInterval(() => void read().catch(() => undefined), 3000) : undefined; // the live stream is faster
    return () => {
      off?.();
      clearInterval(poll);
    };
  }, [read, live, camera, running]);

  if (!camera) return null;
  const start = async () => {
    setBusy(true);
    setError("");
    try {
      setDrill(await startDrill(await getToken(), camera));
    } catch (e) {
      setError(`The drill didn’t start. ${toApiError(e).message}`);
    } finally {
      setBusy(false);
    }
  };

  const verdict = drill && now ? drillVerdict(drill, now) : null;
  const broken = drill?.checks.find((c) => c.state === "failed");
  const at = drill?.resolved_at ? `${dayPKT(drill.resolved_at)}, ${clockPKT(drill.resolved_at)}` : "";
  const [tone, title] =
    verdict === "running" ? ["text-ui-accent", "Drill running…"]
    : verdict === "proven" ? ["text-ui-ok", "Proven: an alert reached a person"]
    : verdict === "old" ? ["text-ui-warn", `Last proof is older than ${PROOF_HOURS} hours`]
    : verdict === "broken" ? ["text-ui-danger-text", `Broken link: ${broken ? CHECKS[broken.name].toLowerCase() : "the drill was not finished"}`]
    : ["text-ui-warn", "Not proven yet"];

  return (
    <section className="mb-7 rounded-xl border border-ui-line bg-ui-panel p-5" aria-labelledby="proof-title" data-testid="proof-card">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <ShieldCheck size={24} strokeWidth={1.5} className={`shrink-0 ${tone}`} />
        <div className="min-w-0 flex-1 basis-60" aria-live="polite">
          <h2 id="proof-title" className="text-[17px] font-semibold leading-6">Would anyone know?</h2>
          <p className={`mt-0.5 text-[13px] font-medium ${tone}`} data-testid="proof-verdict">{title}</p>
          <p className="mt-0.5 text-xs leading-[18px] text-ui-muted">
            {cameraName(camera)}
            {at && ` · tested ${at}`}
            {!drill && " · A drill draws a test person into the live picture and follows the alert to a phone and an answer."}
          </p>
        </div>
        <button type="button" onClick={() => void start()} disabled={busy || running} className={`${solidButton} max-sm:w-full`} data-testid="start-drill">
          {running ? "Drill running…" : "Run a drill"}
        </button>
      </div>
      {error && <p role="alert" className="mt-3 text-xs text-ui-danger-text">{error}</p>}
      {drill && <DrillChecks drill={drill} />}
    </section>
  );
}
