"use client";

import { useState } from "react";
import { useAuth } from "../AuthProvider";
import Dialog, { CloseButton } from "../console/Dialog";
import { quietButton, solidButton } from "../StatePanel";
import { givePermission } from "@/lib/api";
import { zoneName } from "@/lib/cameras";
import { isoToPktInput, peopleError, pktInputToIso } from "@/lib/people";
import type { Permission, Person, Pilot } from "@/types/people";

const HOUR = 3_600_000;

interface Props {
  person: Person | null;
  pilot: Pilot;
  now: number;
  onClose: () => void;
  onGiven: (p: Permission) => void;
}

/** Permission for the pilot's zone, always with a start and an end. */
export default function PermissionDialog(p: Props) {
  return (
    <Dialog open={!!p.person} onClose={p.onClose} label="Give permission" className="w-[440px]">
      {p.person && <Form {...p} person={p.person} />}
    </Dialog>
  );
}

function Form({ person, pilot, now, onClose, onGiven }: Props & { person: Person }) {
  const { getToken } = useAuth();
  const [from, setFrom] = useState(() => isoToPktInput(now));
  const [to, setTo] = useState(() => isoToPktInput(now + 8 * HOUR));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [start, end] = [pktInputToIso(from), pktInputToIso(to)];
  const problem = !start || !end ? "Choose both times." : Date.parse(end) <= Date.parse(start) ? "The end must be after the start." : Date.parse(end) <= now ? "The end time has already passed." : Date.parse(end) - Date.parse(start) > 90 * 24 * HOUR ? "A permission can last at most 90 days." : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem || !start || !end) return;
    setBusy(true);
    setError(null);
    try {
      onGiven(await givePermission(await getToken(), person.person_id, { camera_id: pilot.camera_id, zone_id: pilot.zone_id, valid_from: start, valid_to: end }));
    } catch (err) {
      setError(`Permission wasn’t given. ${peopleError(err)}`);
      setBusy(false);
    }
  };
  const input = "mt-2 h-11 w-full rounded-md border border-ui-line bg-ui-control px-3 text-base sm:text-[13px]";
  return (
    <form onSubmit={submit} className="relative p-5" data-testid="permission-form">
      <CloseButton onClick={onClose} />
      <h2 className="pr-14 text-[21px] font-semibold leading-[30px]">Permission for {person.display_name}</h2>
      <p className="mt-1.5 text-[13px] leading-5 text-ui-muted">{zoneName(pilot.zone_id)} only. Times are UTC+05:00. Their entries still raise an alert.</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <label className="text-[13px] font-medium">Starts<input type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} className={input} data-autofocus /></label>
        <label className="text-[13px] font-medium">Ends<input type="datetime-local" required value={to} onChange={(e) => setTo(e.target.value)} className={input} /></label>
      </div>
      <p className="mt-3 min-h-4 text-xs text-ui-danger-text" role="alert">{error ?? problem}</p>
      <div className="mt-4 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={quietButton}>Cancel</button>
        <button type="submit" disabled={busy || !!problem} className={solidButton}>{busy ? "Saving…" : "Give permission"}</button>
      </div>
    </form>
  );
}
