"use client";

import { useState } from "react";
import { useAuth } from "../AuthProvider";
import { quietButton } from "../StatePanel";
import { IdentityBadge } from "./IdentityBadge";
import { reviewIdentity, toApiError } from "@/lib/api";
import { PERMISSION_TEXT, reasonText, useIdentities } from "@/lib/people";
import { clockPKT, dayPKT } from "@/lib/time";
import type { Incident } from "@/types/incident";
import type { IncidentIdentity, Verdict } from "@/types/people";

const VERDICTS: { key: Verdict; label: string }[] = [
  { key: "same_person", label: "Same person" },
  { key: "different_person", label: "Different person" },
  { key: "cannot_tell", label: "Can’t tell" },
];

/** The identity part of an incident: what the card says, how far it can be trusted, and the operator's own answer. */
export default function IdentityReview({ incident }: { incident: Incident }) {
  const { getToken } = useAuth();
  const items = useState(() => [incident])[0];
  const fetched = useIdentities(items)[incident.id];
  const [answered, setAnswered] = useState<IncidentIdentity | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const identity = answered ?? fetched;
  if (!identity) return null;

  const answer = async (verdict: Verdict) => {
    setBusy(true);
    setError(null);
    try {
      setAnswered(await reviewIdentity(await getToken(), incident.id, verdict));
    } catch (e) {
      setError(`Your answer wasn’t saved. ${toApiError(e).message}`);
    } finally {
      setBusy(false);
    }
  };
  const linked = identity.status !== "not_confirmed";
  const canReview = linked || identity.reason === "operator_rejected";

  return (
    <section className="mt-6 rounded-lg bg-ui-control p-4" aria-label="Registered person check" data-testid="identity-review">
      <div className="flex flex-wrap items-center gap-2.5">
        <h3 className="text-[13px] font-semibold">Registered person check</h3>
        <IdentityBadge identity={identity} className="ring-1 ring-ui-line" />
      </div>
      {linked ? (
        <p className="mt-2.5 text-[13px] leading-5">
          The card shown belongs to <strong className="font-semibold">{identity.person_name}</strong>
          {identity.checked_in_at && `, read at ${clockPKT(identity.checked_in_at)}`}. {identity.permission && PERMISSION_TEXT[identity.permission]}
        </p>
      ) : (
        <p className="mt-2.5 text-[13px] leading-5">{reasonText(identity.reason)}</p>
      )}
      {canReview && (
        <>
          {linked && <p className="mt-1.5 text-xs leading-[18px] text-ui-muted">A printed card can be lent or copied, so it does not prove who this is. Compare the snapshot with the person you know.</p>}
          <p className="mt-3 text-xs font-semibold">Is the person in the snapshot the person on the card?</p>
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
          </p>
        </>
      )}
      {error && <p role="alert" className="mt-1 text-xs text-ui-danger-text">{error}</p>}
      <p className="mt-2 text-xs leading-[18px] text-ui-muted">This never changes or closes the alert. Every entry is recorded and notified.</p>
    </section>
  );
}
