"use client";

import { useState } from "react";
import { useAuth } from "../AuthProvider";
import Dialog, { CloseButton } from "../console/Dialog";
import { quietButton, solidButton } from "../StatePanel";
import { registerPerson } from "@/lib/api";
import { NOTICE_VERSION, peopleError } from "@/lib/people";
import type { Person } from "@/types/people";

interface Props {
  open: boolean;
  onClose: () => void;
  onRegistered: (p: Person) => void;
}

export default function RegisterDialog(p: Props) {
  return (
    <Dialog open={p.open} onClose={p.onClose} label="Register a person" className="w-[520px]">
      <Form {...p} />
    </Dialog>
  );
}

// Changing this text means a new NOTICE_VERSION here and in backend/app/schemas/people.py.
const NOTICE = [
  "SpectriX Ai will keep your name, a check-in card number and the times you are allowed into one restricted zone. No photo, face data or CNIC is stored.",
  "When you enter the zone, the camera’s normal alert is still sent, with a snapshot. If your card was read just before, the alert also shows your name and whether you had permission.",
  "Only this browser’s operators see this in the app. People who run the system’s database can also see it.",
  "Joining is voluntary. You can withdraw at any time: your name, card and permissions are then erased. Snapshots of past alerts stay.",
];

function Form({ onClose, onRegistered }: Props) {
  const { getToken } = useAuth();
  const [name, setName] = useState("");
  const [adult, setAdult] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onRegistered(await registerPerson(await getToken(), name.trim(), NOTICE_VERSION));
    } catch (err) {
      setError(`The person wasn’t registered. ${peopleError(err)}`);
      setBusy(false);
    }
  };
  const check = "mt-3 flex cursor-pointer items-start gap-3 text-[13px] leading-5";
  return (
    <form onSubmit={submit} className="relative p-5" data-testid="register-form">
      <CloseButton onClick={onClose} />
      <h2 className="pr-14 text-[21px] font-semibold leading-[30px]">Register a person</h2>
      <label className="mt-4 block text-[13px] font-medium">
        Name
        <input data-autofocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" className="mt-2 h-11 w-full rounded-md border border-ui-line bg-ui-control px-3 text-base sm:text-[13px]" />
      </label>
      <div className="mt-5 rounded-lg bg-ui-control p-4">
        <h3 className="text-[13px] font-semibold">Read this to the person</h3>
        <ul className="mt-2 list-disc space-y-1.5 pl-4 text-xs leading-[18px] text-ui-muted">
          {NOTICE.map((n) => <li key={n}>{n}</li>)}
        </ul>
      </div>
      <label className={check}>
        <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-current" />
        They are 18 or older.
      </label>
      <label className={check}>
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-current" />
        They heard or read this notice and agreed in person.
      </label>
      {error && <p role="alert" className="mt-3 text-xs text-ui-danger-text">{error}</p>}
      <div className="mt-6 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={quietButton}>Cancel</button>
        <button type="submit" disabled={busy || !name.trim() || !adult || !consent} className={solidButton}>{busy ? "Registering…" : "Register"}</button>
      </div>
    </form>
  );
}
