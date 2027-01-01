"use client";

import { useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { quietButton } from "../StatePanel";
import { reviewIncident, toApiError } from "@/lib/api";
import { incidentTitle, WEAPON_LIMIT, WEAPON_REVIEW_NOTE } from "@/lib/incidents";
import { clockPKT, dayPKT } from "@/lib/time";
import type { Incident, ReviewOutcome } from "@/types/incident";

const ANSWERS: { key: Exclude<ReviewOutcome, "unreviewed">; label: string; done: string }[] = [
  { key: "confirmed", label: "Yes, a weapon", done: "You answered “Yes, a weapon”." },
  { key: "false_alert", label: "No, false alert", done: "You answered “No, false alert”." },
  { key: "uncertain", label: "Can’t tell", done: "You answered “Can’t tell”." },
];

/**
 * The operator's check of a possible weapon. It cannot read as certain: the title says "possible", the summary says
 * what the detector thinks and that it is not proof, and the measured limitation is always shown. The answer is only
 * recorded; nothing is enforced or closed automatically.
 */
export default function WeaponReview({ incident, onUpdated }: { incident: Incident; onUpdated: (incident: Incident) => void }) {
  const { getToken } = useAuth();
  const [busy, setBusy] = useState<ReviewOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answered = ANSWERS.find((a) => a.key === incident.review_outcome) ?? null;
  const what = incident.weapon_class === "gun" ? "a gun" : incident.weapon_class === "knife" ? "a knife" : "a weapon";

  const answer = async (outcome: ReviewOutcome) => {
    if (busy) return;
    setBusy(outcome);
    setError(null);
    try {
      onUpdated(await reviewIncident(await getToken(), incident.id, outcome));
    } catch (err) {
      setError(`Your answer wasn’t saved. ${toApiError(err).message}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="weapon-check" className="mt-6 rounded-lg bg-ui-control p-4" data-testid="weapon-review">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="weapon-check" className="text-sm font-semibold">Weapon check</h3>
        <span className="inline-flex h-6 items-center gap-1 rounded px-2 text-xs font-medium bg-ui-warn-bg text-ui-warn" data-testid="weapon-badge">
          <AlertTriangle size={13} aria-hidden /> {incidentTitle(incident)}
        </span>
      </div>
      <p className="mt-2 text-[13px] leading-5">
        The detector thinks the snapshot may show <strong>{what}</strong>. This is not proof. Look at the snapshot before you act.
      </p>

      <fieldset className="mt-4" aria-describedby="weapon-answer-note">
        <legend className="text-[13px] font-semibold">Does the snapshot show a weapon?</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {ANSWERS.map((a) => (
            <button
              key={a.key}
              type="button"
              aria-pressed={incident.review_outcome === a.key}
              aria-disabled={busy !== null}
              onClick={() => void answer(incident.review_outcome === a.key ? "unreviewed" : a.key)}
              className={`${quietButton} bg-ui-side! ${incident.review_outcome === a.key ? "text-ui-accent! ring-2 ring-ui-accent" : ""} aria-disabled:cursor-wait aria-disabled:opacity-60`}
              data-testid={`weapon-answer-${a.key}`}
            >
              {busy === a.key ? "Saving…" : a.label}
            </button>
          ))}
        </div>
        <p id="weapon-answer-note" role="status" className="mt-2 text-xs leading-[18px] text-ui-muted" data-testid="weapon-answer-status">
          {answered
            ? `${answered.done}${incident.reviewed_at ? ` ${dayPKT(incident.reviewed_at)} at ${clockPKT(incident.reviewed_at)}.` : ""} Press it again to take it back.`
            : WEAPON_REVIEW_NOTE}
        </p>
        {error && <p role="alert" className="mt-2 text-xs leading-4 text-ui-danger">{error}</p>}
      </fieldset>

      <p className="mt-4 flex gap-2 text-xs leading-[18px]" data-testid="weapon-limits">
        <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
        <span><strong className="font-semibold">Weapon detection is unreliable so far:</strong> {WEAPON_LIMIT}</span>
      </p>
    </section>
  );
}
