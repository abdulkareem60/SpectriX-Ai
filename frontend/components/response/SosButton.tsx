"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Phone } from "lucide-react";
import { useAuth } from "../AuthProvider";
import Dialog, { CloseButton } from "../console/Dialog";
import { useConsoleData } from "../console/ConsoleData";
import { quietButton } from "../StatePanel";
import { useResponseData } from "./ResponseData";
import { getIncident, raiseSos, resolveIncident, sendSosLocation, toApiError } from "@/lib/api";
import { lastReach } from "@/lib/response";
import { clockPKT } from "@/lib/time";
import type { Incident, IncidentLocation } from "@/types/incident";

const HOLD_MS = 1200; // long enough that a pocket or a slip does not call everyone
const RETRY_MS = 3000;
const FOLLOW_MS = 5000; // the live stream is faster; this covers a dropped stream

/** Where this device is, only ever asked after SOS was pressed. */
const locate = () =>
  new Promise<IncidentLocation | null>((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      ({ coords, timestamp }) => resolve({ latitude: coords.latitude, longitude: coords.longitude, accuracy_m: coords.accuracy, taken_at: new Date(timestamp).toISOString() }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 10_000 },
    );
  });

export default function SosButton() {
  const { state: auth, getToken } = useAuth();
  const { live } = useConsoleData();
  const { team } = useResponseData();
  const [open, setOpen] = useState(false);
  const [holding, setHolding] = useState(false);
  const [press, setPress] = useState<string | null>(null); // one press: the same ID is used for every retry
  const [failure, setFailure] = useState("");
  const [sos, setSos] = useState<Incident | null>(null);
  const [place, setPlace] = useState<"asking" | "sent" | "none">("asking");
  const [cancelling, setCancelling] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const others = team ? team.devices.filter((d) => !d.this_device) : null;
  const reachable = others?.filter((d) => d.notifications).length ?? 0;

  const release = useCallback(() => {
    clearTimeout(timer.current);
    setHolding(false);
  }, []);
  const hold = () => {
    clearTimeout(timer.current);
    setHolding(true);
    timer.current = setTimeout(() => {
      setHolding(false);
      setFailure("");
      setPlace("asking");
      navigator.vibrate?.(200);
      setPress(crypto.randomUUID());
    }, HOLD_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // Send at once, and keep trying until the server has it. The position follows when the device knows it.
  useEffect(() => {
    if (!press) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout>;
    const position = locate();
    const send = async () => {
      try {
        const sent = await raiseSos(await getToken(), { client_id: press });
        if (!current) return;
        setSos(sent);
        setFailure("");
        const location = await position;
        if (location) await sendSosLocation(await getToken(), sent.id, location);
        if (current) setPlace(location ? "sent" : "none");
      } catch (e) {
        if (!current) return;
        setSos((s) => {
          if (!s) retry = setTimeout(() => void send(), RETRY_MS);
          else setPlace("none");
          return s;
        });
        setFailure(toApiError(e).message);
      }
    };
    void send();
    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [press, getToken]);

  const id = sos?.id;
  useEffect(() => {
    if (!id) return;
    const read = async () => setSos(await getIncident(await getToken(), id));
    const off = live?.onIncident((p) => p.incident.id === id && setSos(p.incident));
    const poll = setInterval(() => void read().catch(() => undefined), FOLLOW_MS);
    return () => {
      off?.();
      clearInterval(poll);
    };
  }, [id, live, getToken]);

  if (auth.status !== "signed-in") return null;

  const reset = () => {
    setPress(null);
    setSos(null);
    setFailure("");
  };
  const close = () => {
    release();
    setOpen(false);
    if (sos?.resolved_at) reset(); // an open SOS stays, so opening the dialog again shows its state
  };
  const cancel = async () => {
    if (!sos) return reset(); // nothing reached the server yet
    setCancelling(true);
    try {
      setSos(await resolveIncident(await getToken(), sos.id, "false_alert", ""));
      setFailure("");
    } catch (e) {
      setFailure(`The SOS is still active. ${toApiError(e).message}`);
    } finally {
      setCancelling(false);
    }
  };

  const reach = sos ? lastReach(sos) : null;
  const answered = sos?.status === "acknowledged" && !sos.resolved_at;
  const cancelled = !!sos?.timeline?.some((t) => t.kind === "cancelled");

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="sos-open"
        aria-label={press && !sos?.resolved_at ? "SOS active" : "SOS"}
        className={`flex h-11 items-center rounded-md bg-[#b3261e] px-3.5 text-[13px] font-bold tracking-wide text-white transition-[filter] hover:brightness-110 ${press && !sos?.resolved_at ? "animate-pulse" : ""}`}
      >
        SOS
      </button>
      <Dialog open={open} onClose={close} label="Emergency SOS" className="w-[400px]">
        <div className="relative p-5" data-testid="sos-dialog">
          <CloseButton onClick={close} />
          <h2 className="pr-12 text-[21px] font-semibold leading-[30px]">Emergency SOS</h2>
          {!press ? (
            <>
              <p className="mt-2 text-xs leading-5 text-ui-muted">
                Alerts your response team with this device’s name, its location if you allow it, and the newest camera picture. It is repeated until someone answers.
              </p>
              {others && reachable === 0 && (
                <p className="mt-3 rounded-md bg-ui-warn-bg px-3 py-2.5 text-xs leading-5 text-ui-warn" data-testid="sos-no-team">
                  No other device has notifications on. Only someone with this site open will see it. Add a device in Settings.
                </p>
              )}
              <button
                type="button"
                data-testid="sos-hold"
                onPointerDown={hold}
                onPointerUp={release}
                onPointerLeave={release}
                onPointerCancel={release}
                onContextMenu={(e) => e.preventDefault()}
                onKeyDown={(e) => (e.key === " " || e.key === "Enter") && !e.repeat && hold()}
                onKeyUp={release}
                onBlur={release}
                className="relative mx-auto mt-6 flex size-40 touch-none select-none items-center justify-center overflow-hidden rounded-full bg-[#b3261e] text-center font-bold text-white"
              >
                <span className={`absolute inset-x-0 bottom-0 bg-[#7d150f] ${holding ? "h-full transition-[height] duration-[1200ms] ease-linear" : "h-0"}`} />
                <span className="relative text-[17px] leading-6">{holding ? "Keep holding…" : "Hold to send SOS"}</span>
              </button>
            </>
          ) : (
            <div className="mt-4 space-y-3 text-[13px] leading-5" aria-live="assertive">
              <p data-testid="sos-state" className={`rounded-md px-3.5 py-3 text-[15px] font-semibold leading-[22px] ${cancelled ? "bg-ui-control" : answered || sos?.resolved_at ? "bg-ui-ok-bg text-ui-ok" : "bg-ui-danger-bg text-ui-danger-text"}`}>
                {!sos
                  ? failure
                    ? "NOT SENT YET. Trying again…"
                    : "Sending…"
                  : cancelled
                    ? "SOS cancelled. Your team was told."
                    : sos.resolved_at
                      ? `Closed by ${sos.resolved_by_label ?? "your team"}`
                      : answered
                        ? `${sos.acknowledged_by_label ?? "Someone"} is responding`
                        : "Sent. Nobody has answered yet"}
              </p>
              {sos && !sos.resolved_at && (
                <ul className="space-y-1 text-xs leading-5 text-ui-muted">
                  {!answered && <li>
                    {reach === null ? "Notifying your team…" : reach === 0 ? "No other device could be notified. Call for help yourself." : `Notification sent to ${reach} ${reach === 1 ? "device" : "devices"}.`}
                    {sos.escalation_level > 0 && ` Reminder ${sos.escalation_level} sent.`}
                  </li>}
                  <li>
                    {place === "asking" ? "Finding your location…" : place === "sent" ? `Location sent${sos.location ? `, accurate to about ${Math.round(sos.location.accuracy_m)} m` : ""}.` : "Location not available. Tell your team where you are."}
                  </li>
                  {answered && <li>Answered at {clockPKT(sos.acknowledged_at)}.</li>}
                </ul>
              )}
              {failure && <p role="alert" className="text-xs text-ui-danger-text">{failure}</p>}
              {sos?.resolved_at ? (
                <button type="button" onClick={close} className={`${quietButton} w-full`}>Done</button>
              ) : (
                <button type="button" onClick={() => void cancel()} disabled={cancelling} className={`${quietButton} w-full`} data-testid="sos-cancel">
                  {cancelling ? "Cancelling…" : "I’m safe. Cancel SOS"}
                </button>
              )}
            </div>
          )}
          <div className="mt-6 border-t border-ui-line pt-4">
            <p className="text-xs leading-5 text-ui-muted">This does not contact the police or an ambulance. In danger, call them yourself:</p>
            <div className="mt-2.5 flex gap-2.5">
              <a href="tel:15" className={`${quietButton} flex-1`}><Phone size={15} /> Police 15</a>
              <a href="tel:1122" className={`${quietButton} flex-1`}><Phone size={15} /> Rescue 1122</a>
            </div>
          </div>
        </div>
      </Dialog>
    </>
  );
}
