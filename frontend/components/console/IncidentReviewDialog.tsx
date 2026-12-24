"use client";

import { useEffect, useState } from "react";
import { Check, MapPin } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { EvidenceImage } from "../EvidenceImage";
import { IncidentStatusBadge, ReviewOutcomeLabel } from "../IncidentBadges";
import { quietButton } from "../StatePanel";
import IdentityReview from "../people/IdentityReview";
import { useConsoleData } from "./ConsoleData";
import Dialog, { CloseButton } from "./Dialog";
import DrillChecks from "../response/DrillChecks";
import { useResponseData } from "../response/ResponseData";
import { acknowledgeIncident, resolveIncident, toApiError } from "@/lib/api";
import { cameraCode, cameraName, zoneName } from "@/lib/cameras";
import { entriesLabel, eventLabel, shortId, snapshots } from "@/lib/incidents";
import { byUrgency, mapLink, needsAnswer, timelineText, whereText } from "@/lib/response";
import { clockPKT, dayPKT, useNow } from "@/lib/time";
import type { Incident, ReviewOutcome } from "@/types/incident";

const NOTE_MAX = 500; // API limit

interface Props {
  incident: Incident | null;
  onClose: () => void;
  /** Called with the incident the API returned after an answer, and when another device changes it. */
  onUpdated: (incident: Incident) => void;
}

export default function IncidentReviewDialog({ incident, onClose, onUpdated }: Props) {
  return (
    <Dialog open={!!incident} onClose={onClose} label="Incident review" className="w-[358px] bg-ui-side! md:w-[620px] lg:w-[1040px]">
      {incident && <Review key={incident.id} incident={incident} onClose={onClose} onUpdated={onUpdated} />}
    </Dialog>
  );
}

function Review({ incident, onClose, onUpdated }: Props & { incident: Incident }) {
  const { state: auth, getToken } = useAuth();
  const [note, setNote] = useState("");
  const [picture, setPicture] = useState(0);
  const pictures = snapshots(incident);
  const shown = pictures[picture] ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const acknowledged = incident.status === "acknowledged";
  const { live, unhandled } = useConsoleData();
  const now = useNow();
  const { team } = useResponseData();
  const zoneEntry = incident.event_type === "restricted_zone_entry";
  const me = team?.devices.find((d) => d.this_device)?.browser_id;
  const ownSos = !!incident.raised_by_browser && incident.raised_by_browser === me;

  // This dialog covers the alert bar, so it has to say when somebody else needs an answer.
  const other = unhandled.state.phase === "ready" && now ? unhandled.state.items.filter((i) => i.id !== incident.id && (!me || i.raised_by_browser !== me) && needsAnswer(i, now)).sort(byUrgency)[0] : undefined;

  // Another device may answer while this is open: two people should not both go.
  useEffect(() => live?.onIncident((p) => p.incident.id === incident.id && onUpdated(p.incident)), [live, incident.id, onUpdated]);

  const resolve = async (outcome: Exclude<ReviewOutcome, "unreviewed">) => {
    setBusy(true);
    setError(null);
    try {
      onUpdated(await resolveIncident(await getToken(), incident.id, outcome, note));
    } catch (err) {
      setError(`The outcome wasn’t saved. ${toApiError(err).message}`);
    } finally {
      setBusy(false);
    }
  };
  const uid = auth.status === "signed-in" ? auth.user.uid : null;

  const acknowledge = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onUpdated(await acknowledgeIncident(await getToken(), incident.id, note));
    } catch (err) {
      setError(`The incident wasn’t acknowledged. ${toApiError(err).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={acknowledge} className="relative p-5 lg:p-6" data-testid="incident-review">
      <CloseButton onClick={onClose} className="absolute right-3.5 top-3.5" />
      {other && (
        <button type="button" role="alert" onClick={onClose} data-testid="other-alert" className="mb-4 mr-12 block rounded-md border border-ui-danger-line bg-ui-danger-bg px-3.5 py-2.5 text-left text-[13px] leading-5 text-ui-danger-text">
          <span className="font-semibold">Another alert is waiting: {eventLabel(other.event_type)}</span>
          <span className="block text-xs">{whereText(other)} · Close this to answer it</span>
        </button>
      )}
      <p className="text-xs font-medium leading-[18px] text-ui-muted">{shortId(incident.id)}</p>
      <h2 className="mt-3 pr-12 text-[22px] font-semibold leading-8 lg:text-[26px] lg:leading-[38px]">{eventLabel(incident.event_type)}</h2>
      <p className="mt-2.5" data-testid="review-status">
        <IncidentStatusBadge status={incident.status} />
      </p>

      <div className="mt-6 grid gap-x-8 lg:grid-cols-[640px_1fr] lg:grid-rows-[auto_1fr]">
        <div className="lg:row-span-2">
          <EvidenceImage key={shown?.uri ?? "none"} uri={shown?.uri ?? null} />
          <p className="mt-3 text-xs leading-4 text-ui-muted">
            {incident.event_type === "monitoring_stopped" ? "Last picture received" : incident.event_type === "drill" ? "Test picture: the person was drawn in" : "Captured snapshot"}{(pictures.length > 1 || !zoneEntry) && shown?.captured_at ? ` at ${clockPKT(shown.captured_at)}` : ""} · not live video
          </p>
          {pictures.length > 1 && (
            <div role="group" aria-label="Snapshots of each entry" className="mt-2.5 flex flex-wrap gap-2" data-testid="entry-pictures">
              {pictures.map((p, i) => (
                <button
                  key={p.uri}
                  type="button"
                  aria-pressed={i === picture}
                  onClick={() => setPicture(i)}
                  className={`flex h-9 items-center rounded-md px-3 text-xs font-medium max-sm:h-11 ${i === picture ? "bg-ui-active text-ui-text ring-1 ring-ui-accent" : "bg-ui-control hover:bg-ui-control-hover"}`}
                >
                  Entry {i + 1}
                </button>
              ))}
            </div>
          )}
          <IdentityReview incident={incident} />
        </div>

        <div className="mt-3 lg:mt-0">
          <h3 className="hidden text-lg font-semibold leading-[27px] lg:block">Incident details</h3>
          <dl className="space-y-3 lg:mt-6 lg:space-y-6">
            <Detail label="Camera">{[cameraName(incident.camera_id), cameraCode(incident.camera_id)].filter(Boolean).join(" · ")}</Detail>
            {zoneEntry && <Detail label="Zone">{zoneName(incident.zone_id)}</Detail>}
            {incident.raised_by_label && <Detail label={incident.event_type === "drill" ? "Started by" : "Asked for help"}>{incident.raised_by_label}</Detail>}
            {incident.message && <Detail label="Message">{incident.message}</Detail>}
            {incident.location && (
              <Detail label="Location of the device">
                <a href={mapLink(incident.location)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-ui-accent underline underline-offset-2" data-testid="sos-location">
                  <MapPin size={15} /> Open in Google Maps
                </a>
                <span className="mt-1 block text-xs font-normal text-ui-muted">
                  Accurate to about {Math.round(incident.location.accuracy_m)} m, at {clockPKT(incident.location.taken_at)}. Erased when the SOS is closed.
                </span>
              </Detail>
            )}
            <Detail label="Occurred · UTC+05:00">
              {dayPKT(incident.occurred_at)} · {clockPKT(incident.occurred_at)}
            </Detail>
            {entriesLabel(incident) && (
              <Detail label="Entries into the zone">
                {incident.event_count} · last at {clockPKT(incident.last_event_at)}
              </Detail>
            )}
          </dl>
          <p className="mt-4 text-xs leading-[18px] text-ui-muted">
            {zoneEntry && (
              <>
                Detection confidence {Math.round(incident.detection_score * 100)}%
                <br />
              </>
            )}
            {incident.event_type !== "drill" && <ReviewOutcomeLabel outcome={incident.review_outcome} />}
          </p>
        </div>

        <div className="order-last mt-6 max-lg:sticky max-lg:bottom-0 max-lg:-mx-5 max-lg:-mb-5 max-lg:bg-ui-side max-lg:px-5 max-lg:pb-5 max-lg:pt-3 lg:order-none">
          <h3 className="hidden text-xs leading-[18px] text-ui-muted lg:block">Response</h3>
          {acknowledged ? (
            <p className="flex h-11 items-center gap-2 rounded-md bg-ui-control px-3.5 text-[13px] font-semibold text-ui-ok lg:mt-2.5" role="status">
              <Check size={16} /> {incident.resolved_at ? "Closed" : incident.acknowledged_by_label ? `${incident.acknowledged_by_label} is responding` : "Acknowledged"}
            </p>
          ) : ownSos ? (
            <p className="rounded-md bg-ui-control px-3.5 py-3 text-[13px] leading-5 lg:mt-2.5">This is your SOS. Another device has to answer it. If you are safe, cancel it below.</p>
          ) : (
            <button
              type="submit"
              disabled={busy}
              data-testid="acknowledge"
              className="flex h-11 w-full items-center justify-center rounded-md bg-ui-solid px-3.5 text-[13px] font-semibold text-ui-on-solid transition-[filter] hover:brightness-110 disabled:cursor-wait disabled:opacity-60 lg:mt-2.5"
            >
              {busy ? "Sending…" : "I’m responding"}
            </button>
          )}
          {error && <p role="alert" className="mt-2 text-xs leading-4 text-ui-danger">{error}</p>}
          <p className="mt-4 hidden text-xs leading-[21px] text-ui-muted lg:block">
            {acknowledged ? (
              <>
                {incident.event_type === "drill" && !incident.acknowledged_by_label ? "The drill ended without an answer" : incident.acknowledged_by_label ? `By ${incident.acknowledged_by_label}` : incident.acknowledged_by && incident.acknowledged_by === uid ? "By you" : "By another operator"}
                {incident.acknowledged_at && ` on ${dayPKT(incident.acknowledged_at)} at ${clockPKT(incident.acknowledged_at)}`}.
              </>
            ) : (
              <>
                This stops the reminders and tells the other devices.
                <br />
                It does not dismiss future alerts.
              </>
            )}
          </p>
        </div>

        <div className="mt-6 border-ui-line lg:col-span-2 lg:mt-5 lg:border-t lg:pt-6">
          {!incident.resolved_at && (acknowledged || ownSos) && (
            <div className="mb-6" data-testid="outcome">
              <h3 className="text-[13px] font-semibold lg:text-[17px] lg:leading-[25px]">{ownSos ? "Are you safe?" : "What did you find?"}</h3>
              <div className="mt-3 flex flex-wrap gap-2.5">
                {(ownSos ? ([["false_alert", "I’m safe. Cancel SOS"]] as const) : ([["confirmed", zoneEntry ? "Real event" : "It was real"], ["false_alert", "False alert"], ["uncertain", "Not sure"]] as const)).map(([outcome, text]) => (
                  <button key={outcome} type="button" disabled={busy} onClick={() => void resolve(outcome)} data-testid={`outcome-${outcome}`} className={quietButton}>
                    {text}
                  </button>
                ))}
              </div>
            </div>
          )}
          {incident.event_type === "drill" && (
            <div className="mb-6">
              <h3 className="text-[13px] font-semibold lg:text-[17px] lg:leading-[25px]">Drill result</h3>
              <DrillChecks drill={incident} />
            </div>
          )}
          {incident.timeline?.length > 0 && (
            <div className="mb-6">
              <h3 className="text-[13px] font-semibold lg:text-[17px] lg:leading-[25px]">Response timeline</h3>
              <ol className="mt-3 space-y-2 text-xs leading-[18px]" data-testid="timeline">
                {incident.timeline.map((t, i) => (
                  <li key={i} className="flex gap-3">
                    <time className="shrink-0 tabular-nums text-ui-muted">{clockPKT(t.at)}</time>
                    <span className={t.kind === "escalated" || t.kind === "unanswered" ? "font-medium text-ui-danger-text" : ""}>
                      {timelineText(t)}
                      {(t.kind === "resolved" || t.kind === "cancelled") && t.detail && `: ${t.detail}`}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {acknowledged ? (
            <>
              <h3 className="text-[13px] font-semibold lg:text-[17px] lg:leading-[25px]">Operator notes</h3>
              <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-[18px] text-ui-muted lg:mt-4 lg:text-sm" data-testid="operator-note">
                {incident.acknowledgement_note || "No operator notes"}
              </p>
            </>
          ) : (
            <>
              <label htmlFor="operator-note" className="block text-[13px] font-semibold lg:text-[17px] lg:leading-[25px]">Operator notes</label>
              <textarea
                id="operator-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={NOTE_MAX}
                rows={3}
                placeholder="Optional. Add context for the next operator."
                className="mt-2 block w-full resize-y rounded-md bg-ui-control px-3 py-2.5 text-base placeholder:text-ui-muted sm:text-[13px] sm:leading-5 lg:mt-3"
              />
              <p className="mt-2 text-xs leading-4 text-ui-muted">
                Saved when you acknowledge{auth.status === "signed-in" && auth.email ? `, recorded under ${auth.email}` : ""}. {note.length}/{NOTE_MAX}
              </p>
            </>
          )}
        </div>
      </div>
    </form>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs leading-4 text-ui-muted lg:leading-[18px]">{label}</dt>
      <dd className="mt-0.5 break-words text-[13px] font-medium leading-[19px] lg:mt-1.5 lg:text-sm lg:leading-[21px]">{children}</dd>
    </div>
  );
}
