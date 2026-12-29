"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ChevronRight, Info } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { useConsoleData } from "../console/ConsoleData";
import { quietButton } from "../StatePanel";
import { IdentityBadge } from "./IdentityBadge";
import PrivateImage from "./PrivateImage";
import { incidentIdentity, referenceFaceImage, reviewIdentity, seenFaceImage } from "@/lib/api";
import { MEASURED_RATE, PERMISSION_TEXT, peopleError, RATE_SHORT, reasonText, ROLE_LABEL } from "@/lib/people";
import { clockPKT, dayPKT } from "@/lib/time";
import type { Incident } from "@/types/incident";
import type { IncidentIdentity, Verdict } from "@/types/people";

const VERDICTS: { key: Verdict; label: string }[] = [
  { key: "same_person", label: "Same person" },
  { key: "different_person", label: "Not the same person" },
  { key: "cannot_tell", label: "Can’t tell" },
];
const MATCH = 0.5; // backend/app/services/people.py
const MIN_FACE = 40;

type Load = { phase: "loading" } | { phase: "none" } | { phase: "error"; message: string } | { phase: "ready"; identity: IncidentIdentity };

/**
 * The face check of one incident. Built so it cannot read as certain: a machine match is a "likely match" and every
 * statement about permission is conditional on it; only the operator's own "Same person" answer is recorded as theirs.
 * The face the camera saw comes first, the enrolled photo second (NIST and DOJ guidance: humans adjudicate, and are
 * prone to confirming what the system suggests).
 */
export default function IdentityReview({ incident }: { incident: Incident }) {
  const { getToken } = useAuth();
  const { live } = useConsoleData();
  const [load, setLoad] = useState<Load>({ phase: "loading" });
  const [again, setAgain] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => live?.onIdentity((m) => m.incident_id === incident.id && setAgain((n) => n + 1)), [live, incident.id]);
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        const found = await incidentIdentity(await getToken(), incident.id, stop.signal);
        if (!stop.signal.aborted) setLoad(found ? { phase: "ready", identity: found } : { phase: "none" });
      } catch (e) {
        if (!stop.signal.aborted) setLoad({ phase: "error", message: peopleError(e) });
      }
    })();
    return () => stop.abort();
  }, [getToken, incident.id, incident.event_count, again]);

  const identity = load.phase === "ready" ? load.identity : null;
  const seen = useCallback((t: string, s: AbortSignal) => seenFaceImage(t, incident.id, identity?.event_id ?? "", s), [incident.id, identity?.event_id]);
  const reference = useCallback((t: string, s: AbortSignal) => referenceFaceImage(t, incident.id, s), [incident.id]);

  if (load.phase === "none") return null; // no face check for this incident (face matching off, or nobody enrolled)
  if (load.phase === "loading")
    return (
      <section className="mt-6 rounded-lg bg-ui-control p-4" aria-label="Face check" aria-busy="true" data-testid="identity-review">
        <p className="text-[13px] text-ui-muted" role="status">Loading the face check…</p>
      </section>
    );
  if (load.phase === "error" || !identity)
    return (
      <section className="mt-6 rounded-lg bg-ui-control p-4" aria-label="Face check" data-testid="identity-review">
        <p role="alert" className="text-[13px]">The face check couldn’t be loaded. {load.phase === "error" ? load.message : ""} The alert itself is unaffected.</p>
        <button type="button" className={`${quietButton} mt-3 bg-ui-side!`} onClick={() => { setLoad({ phase: "loading" }); setAgain((n) => n + 1); }}>Try again</button>
      </section>
    );

  const answer = async (verdict: Verdict) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setLoad({ phase: "ready", identity: await reviewIdentity(await getToken(), incident.id, verdict) });
    } catch (e) {
      setError(`Your answer wasn’t saved. ${peopleError(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const likely = identity.status === "identified";
  const confirmed = likely && identity.review?.verdict === "same_person";
  const rejected = identity.reason === "operator_rejected";
  const who = identity.person_name ? `${identity.person_name}${identity.person_role ? ` (${ROLE_LABEL[identity.person_role].toLowerCase()})` : ""}` : null;
  const comparable = (likely && !!identity.person_id) || !!identity.candidate || rejected;
  const showReference = (likely && !!identity.person_id && identity.reason !== "person_deleted") || !!identity.candidate;

  const verdict = VERDICTS.find((v) => v.key === identity.review?.verdict)?.label;
  return (
    <section className="mt-6 rounded-lg bg-ui-control p-4" aria-labelledby={`face-${incident.id}`} data-testid="identity-review">
      <div className="flex flex-wrap items-center gap-2.5">
        <h3 id={`face-${incident.id}`} className="text-[13px] font-semibold">Face check</h3>
        <IdentityBadge identity={identity} className="bg-ui-side!" />
        {identity.person_test_identity && <span className="rounded border border-ui-line px-1.5 py-0.5 text-[11px] font-medium text-ui-muted">Test identity</span>}
      </div>

      <div className="mt-3 text-[13px] leading-5" data-testid="identity-summary">
        {likely && who && !confirmed && (
          <p>
            Likely match for <strong className="break-words font-semibold">{who}</strong>. This is not proof of who it was.
          </p>
        )}
        {confirmed && who && (
          <p>
            An operator compared the faces and answered <strong className="font-semibold">same person</strong>: <strong className="break-words font-semibold">{who}</strong>.
          </p>
        )}
        {likely && !who && <p>{reasonText(identity.reason)}</p>}
        {!likely && <p>{reasonText(identity.evidence === "legacy_qr" ? "legacy_qr" : identity.reason)}</p>}
        {likely && identity.permission && (
          <p className="mt-1">
            {confirmed ? "" : "If it is them: "}
            {PERMISSION_TEXT[identity.permission]}
          </p>
        )}
      </div>

      {identity.policy_exception && (
        <p className="mt-2.5 flex items-start gap-2 rounded-md bg-ui-danger-bg px-3 py-2 text-xs font-medium leading-[18px] text-ui-danger-text" data-testid="policy-exception">
          <AlertTriangle size={15} aria-hidden="true" className="mt-px shrink-0" />
          {confirmed ? "Policy exception: a registered person was where or when they are not authorised." : "Possible policy exception. Compare the faces before acting."}
        </p>
      )}

      {(identity.has_crop || comparable) && (
        <div className="mt-3 flex flex-wrap gap-4">
          {identity.has_crop && identity.event_id && (
            <figure className="w-28">
              <PrivateImage load={seen} alt="Face the camera saw at this entry" className="size-28 rounded-md" />
              <figcaption className="mt-1 text-[11px] text-ui-muted">Seen by the camera</figcaption>
            </figure>
          )}
          {showReference && (
            <figure className="w-28">
              <PrivateImage load={reference} alt="Enrolled photo to compare with" className="size-28 rounded-md" />
              <figcaption className="mt-1 break-words text-[11px] text-ui-muted">
                Enrolled photo{identity.candidate && !likely ? ` of the closest person, ${identity.candidate.display_name ?? "name not shown"}` : ""}
              </figcaption>
            </figure>
          )}
        </div>
      )}

      {comparable && (
        <fieldset className="mt-3">
          <legend className="text-[13px] font-semibold">Is the face the camera saw the enrolled person?</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {VERDICTS.map((v) => (
              <button
                key={v.key}
                type="button"
                aria-disabled={busy} // not `disabled`: that would drop keyboard focus while the answer is saved
                aria-pressed={identity.review?.verdict === v.key}
                onClick={() => void answer(v.key)}
                className={`${quietButton} bg-ui-side! ${identity.review?.verdict === v.key ? "text-ui-accent! ring-2 ring-ui-accent" : ""}`}
              >
                {v.label}
              </button>
            ))}
          </div>
          <p className="mt-2 min-h-4 text-xs text-ui-muted" role="status">
            {busy
              ? "Saving your answer…"
              : identity.review
                ? `You answered “${verdict}” on ${dayPKT(identity.review.reviewed_at)} at ${clockPKT(identity.review.reviewed_at)}. You can change it.`
                : "“Not the same person” or “Can’t tell” removes the name and any flag."}
            {identity.status === "uncertain" && identity.review?.verdict === "same_person" && " The automatic result stays unclear; your answer is recorded."}
          </p>
        </fieldset>
      )}
      {error && <p role="alert" className="mt-1 text-xs text-ui-danger-text">{error}</p>}

      <p className="mt-3 flex items-start gap-2 text-xs leading-[18px]" data-testid="identity-limits">
        <Info size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-ui-muted" />
        <span><strong className="font-semibold">Face matching is unreliable so far:</strong> <span className="text-ui-muted">{RATE_SHORT}</span></span>
      </p>

      <details className="group mt-2" data-testid="identity-more">
        <summary className="inline-flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-md text-xs font-medium text-ui-accent [&::-webkit-details-marker]:hidden">
          <ChevronRight size={14} aria-hidden="true" className="transition-transform group-open:rotate-90" /> More details
        </summary>
        <div className="mt-1 space-y-2 text-xs leading-[18px] text-ui-muted">
          {likely && <p>{reasonText(identity.reason)}</p>}
          {identity.evidence === "face_match" && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-ui-text" data-testid="identity-evidence">
              <dt className="text-ui-muted">Views of the face</dt>
              <dd>{identity.samples || "none usable"}</dd>
              <dt className="text-ui-muted">Face size</dt>
              <dd>{identity.face_px ? `${identity.face_px} px across (at least ${MIN_FACE} px is compared)` : "not measured"}</dd>
              {identity.score !== null && (
                <>
                  <dt className="text-ui-muted">Similarity</dt>
                  <dd>
                    {identity.score.toFixed(2)} (a likely match needs {MATCH.toFixed(2)}
                    {identity.second_score !== null && identity.status !== "unknown" ? `; next closest person ${identity.second_score.toFixed(2)}` : ""})
                  </dd>
                </>
              )}
            </dl>
          )}
          <p>{MEASURED_RATE} Small, turned or covered faces are often missed, and an unknown face can still be a registered person.</p>
          <p>The face check never changes, delays or closes the alert.</p>
        </div>
      </details>
    </section>
  );
}
