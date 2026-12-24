"use client";

import { useState } from "react";
import { EyeOff, Siren } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { useConsoleData } from "../console/ConsoleData";
import IncidentReviewDialog from "../console/IncidentReviewDialog";
import { useResponseData } from "./ResponseData";
import { acknowledgeIncident, toApiError } from "@/lib/api";
import { cameraName } from "@/lib/cameras";
import { eventLabel } from "@/lib/incidents";
import { byUrgency, needsAnswer, whereText } from "@/lib/response";
import { clockPKT, useNow } from "@/lib/time";
import type { Incident } from "@/types/incident";

const button = "inline-flex h-11 shrink-0 items-center justify-center rounded-md px-4 text-[13px] font-semibold transition-[filter] hover:brightness-110 disabled:opacity-60";

const PROBLEM = { frozen: "the picture is frozen", dark: "the picture is black", covered: "the lens looks covered" };

/** Across the top of every page: the most urgent alert nobody has answered, and cameras that are no longer watched. */
export default function AlertBar() {
  const { getToken } = useAuth();
  const { unhandled } = useConsoleData();
  const { cameras, team } = useResponseData();
  const now = useNow();
  const [open, setOpen] = useState<Incident | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const me = team?.devices.find((d) => d.this_device)?.browser_id;
  const waiting = unhandled.state.phase === "ready" && now ? unhandled.state.items.filter((i) => needsAnswer(i, now)).sort(byUrgency) : [];
  const alert = waiting[0];
  const mine = !!alert && alert.raised_by_browser === me;
  const silent = cameras?.filter((c) => c.state === "stopped") ?? [];
  const left = alert?.escalate_at && now ? Math.max(0, Math.ceil((Date.parse(alert.escalate_at) - now) / 1000)) : null;

  const respond = async () => {
    setBusy(true);
    setError("");
    try {
      const answered = await acknowledgeIncident(await getToken(), alert.id, "");
      unhandled.applyUpdate(answered);
      if (answered.event_type !== "drill") setOpen(answered); // a drill ends with the answer
    } catch (e) {
      setError(`Your answer wasn’t recorded. ${toApiError(e).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {alert && (
        <div role="alert" data-testid="alert-bar" className={`flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b px-4 py-3 sm:px-7 ${alert.event_type === "drill" ? "border-ui-warn-line bg-ui-warn-bg text-ui-warn" : "border-ui-danger-line bg-ui-danger-bg text-ui-danger-text"}`}>
          <Siren size={22} strokeWidth={1.7} className="shrink-0 max-sm:hidden" />
          <div className="min-w-0 flex-1 basis-56">
            <p className="text-[15px] font-semibold leading-5">
              {mine ? "Your SOS is waiting for an answer" : alert.event_type === "drill" ? "DRILL: please answer. Nobody is really there" : eventLabel(alert.event_type)}
              {waiting.length > 1 && <span className="font-normal"> · {waiting.length - 1} more waiting</span>}
            </p>
            <p className="mt-0.5 break-words text-xs leading-[18px]">
              {mine ? "" : `${whereText(alert)} · `}
              {clockPKT(alert.occurred_at)}
              <span data-testid="escalation">
                {" · "}
                {left === null ? "Nobody answered. No more reminders" : alert.escalation_level ? `Escalated to everyone. Next reminder in ${left} s` : `Escalates in ${left} s`}
              </span>
            </p>
            {error && <p className="mt-1 text-xs font-semibold">{error}</p>}
          </div>
          <div className="flex gap-2.5 max-sm:w-full max-sm:[&>button]:flex-1">
            <button type="button" onClick={() => setOpen(alert)} className={`${button} bg-ui-control text-ui-text`}>
              Details
            </button>
            {!mine && (
              <button type="button" onClick={() => void respond()} disabled={busy} className={`${button} bg-ui-solid text-ui-on-solid`} data-testid="respond">
                {busy ? "Sending…" : "I’m responding"}
              </button>
            )}
          </div>
        </div>
      )}
      {silent.length > 0 && (
        <div role="status" data-testid="not-watching" className="flex items-center gap-3 border-b border-ui-warn-line bg-ui-warn-bg px-4 py-2.5 text-xs leading-[18px] text-ui-warn sm:px-7">
          <EyeOff size={18} strokeWidth={1.7} className="shrink-0" />
          <p>
            <span className="font-semibold">Not being watched: </span>
            {silent.map((c) => `${cameraName(c.camera_id)} (${c.problem ? PROBLEM[c.problem] : `since ${clockPKT(c.last_seen_at)}`})`).join(", ")}. No alert can come from there until it is back.
          </p>
        </div>
      )}
      <IncidentReviewDialog
        incident={open}
        onClose={() => setOpen(null)}
        onUpdated={(i) => {
          setOpen(i);
          unhandled.applyUpdate(i);
        }}
      />
    </>
  );
}

