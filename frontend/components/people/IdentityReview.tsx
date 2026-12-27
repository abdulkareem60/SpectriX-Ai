"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../AuthProvider";
import { quietButton } from "../StatePanel";
import { IdentityBadge } from "./IdentityBadge";
import PrivateImage from "./PrivateImage";
import { incidentIdentity, referenceFaceImage, reviewIdentity, seenFaceImage } from "@/lib/api";
import { PERMISSION_TEXT, peopleError, reasonText, ROLE_LABEL } from "@/lib/people";
import { useConsoleData } from "../console/ConsoleData";
import { clockPKT, dayPKT } from "@/lib/time";
import type { Incident } from "@/types/incident";
import type { IncidentIdentity, Verdict } from "@/types/people";

const VERDICTS: { key: Verdict; label: string }[] = [
  { key: "same_person", label: "Same person" },
  { key: "different_person", label: "Different person" },
  { key: "cannot_tell", label: "Can’t tell" },
];

/** The identity part of an incident: who it was (if the evidence is good enough), how far that can be trusted, whether
 * they were allowed there, and the operator's own comparison of the two faces. */
export default function IdentityReview({ incident }: { incident: Incident }) {
  const { getToken } = useAuth();
  const { live } = useConsoleData();
  const [identity, setIdentity] = useState<IncidentIdentity | null>(null);
  const [arrived, setArrived] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => live?.onIdentity((m) => m.incident_id === incident.id && setArrived((n) => n + 1)), [live, incident.id]);
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        const found = await incidentIdentity(await getToken(), incident.id, stop.signal);
        if (!stop.signal.aborted) setIdentity(found);
      } catch {
        /* the incident is shown either way */
      }
    })();
    return () => stop.abort();
  }, [getToken, incident.id, incident.event_count, arrived]);

  const seen = useCallback((t: string, s: AbortSignal) => seenFaceImage(t, incident.id, identity?.event_id ?? "", s), [incident.id, identity?.event_id]);
  const reference = useCallback((t: string, s: AbortSignal) => referenceFaceImage(t, incident.id, s), [incident.id]);
  if (!identity) return null;

  const answer = async (verdict: Verdict) => {
    setBusy(true);
    setError(null);
    try {
      setIdentity(await reviewIdentity(await getToken(), incident.id, verdict));
    } catch (e) {
      setError(`Your answer wasn’t saved. ${peopleError(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const named = identity.status === "identified" && identity.person_name;
  const comparing = (identity.status === "identified" && !!identity.person_id) || !!identity.candidate || identity.reason === "operator_rejected";
  const evidence =
    identity.evidence === "face_match" && identity.samples
      ? `Based on ${identity.samples} view${identity.samples === 1 ? "" : "s"} of the face, ${identity.face_px ?? "?"} px wide${identity.score !== null ? `, similarity ${identity.score.toFixed(2)}` : ""}${identity.second_score !== null && identity.status !== "unknown" ? ` (next closest ${identity.second_score.toFixed(2)})` : ""}.`
      : null;

  return (
    <section className="mt-6 rounded-lg bg-ui-control p-4" aria-label="Who entered" data-testid="identity-review">
      <div className="flex flex-wrap items-center gap-2.5">
        <h3 className="text-[13px] font-semibold">Who entered</h3>
        <IdentityBadge identity={identity} className="ring-1 ring-ui-line" />
      </div>
      {named ? (
        <p className="mt-2.5 text-[13px] leading-5">
          The face matches <strong className="font-semibold">{identity.person_name}</strong>
          {identity.person_role && ` (${ROLE_LABEL[identity.person_role].toLowerCase()})`}. {identity.permission && PERMISSION_TEXT[identity.permission]}
        </p>
      ) : identity.status === "identified" ? (
        <p className="mt-2.5 text-[13px] leading-5">{reasonText(identity.reason)} {identity.permission && PERMISSION_TEXT[identity.permission]}</p>
      ) : (
        <p className="mt-2.5 text-[13px] leading-5">{reasonText(identity.evidence === "legacy_qr" ? "legacy_qr" : identity.reason)}</p>
      )}
      {identity.policy_exception && <p className="mt-2 rounded-md bg-ui-danger-bg px-3 py-2 text-xs font-medium text-ui-danger-text" data-testid="policy-exception">Policy exception: a recognised person was where or when they are not authorised.</p>}
      {evidence && <p className="mt-1.5 text-xs text-ui-muted">{evidence}</p>}

      {(identity.has_crop || comparing) && (
        <div className="mt-3 flex flex-wrap gap-4">
          {identity.has_crop && identity.event_id && (
            <figure>
              <PrivateImage load={seen} alt="Face the camera saw" className="size-28 rounded-md" />
              <figcaption className="mt-1 text-[11px] text-ui-muted">Seen by the camera</figcaption>
            </figure>
          )}
          {comparing && (identity.person_id || identity.candidate) && (
            <figure>
              <PrivateImage load={reference} alt="Enrolled face" className="size-28 rounded-md" />
              <figcaption className="mt-1 text-[11px] text-ui-muted">
                Enrolled: {identity.person_name ?? identity.candidate?.display_name ?? "deleted"}
                {identity.candidate && !named && ` (closest, ${identity.candidate.score.toFixed(2)})`}
              </figcaption>
            </figure>
          )}
        </div>
      )}

      {comparing && (
        <>
          <p className="mt-2 text-xs leading-[18px] text-ui-muted">Face matching can be wrong, especially on small or turned faces. Compare the two faces and the snapshot before acting.</p>
          <p className="mt-3 text-xs font-semibold">Is the person the camera saw the enrolled person?</p>
          <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Your answer">
            {VERDICTS.map((v) => (
              <button
                key={v.key}
                type="button"
                disabled={busy}
                aria-pressed={identity.review?.verdict === v.key}
                onClick={() => void answer(v.key)}
                className={`${quietButton} bg-ui-side! ${identity.review?.verdict === v.key ? "text-ui-accent! ring-1 ring-ui-accent" : ""}`}
              >
                {v.label}
              </button>
            ))}
          </div>
          <p className="mt-2 min-h-4 text-xs text-ui-muted" role="status">
            {identity.review ? `Answered on ${dayPKT(identity.review.reviewed_at)} at ${clockPKT(identity.review.reviewed_at)}.` : "Not reviewed yet."}
            {identity.status === "uncertain" && identity.review?.verdict === "same_person" && " Your answer is recorded; the match itself stays uncertain."}
          </p>
        </>
      )}
      {error && <p role="alert" className="mt-1 text-xs text-ui-danger-text">{error}</p>}
      <p className="mt-2 text-xs leading-[18px] text-ui-muted">This never changes or closes the alert. Every entry is recorded and notified, recognised or not.</p>
    </section>
  );
}
