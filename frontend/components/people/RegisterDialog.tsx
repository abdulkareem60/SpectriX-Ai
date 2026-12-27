"use client";

import { useState } from "react";
import { useAuth } from "../AuthProvider";
import Dialog, { CloseButton } from "../console/Dialog";
import { quietButton, solidButton } from "../StatePanel";
import { registerPerson } from "@/lib/api";
import { NOTICE_VERSION, peopleError, ROLE_LABEL } from "@/lib/people";
import type { Person, Role } from "@/types/people";

interface Props {
  testOnly: boolean;
  open: boolean;
  onClose: () => void;
  onRegistered: (p: Person) => void;
}

export default function RegisterDialog(p: Props) {
  return (
    <Dialog open={p.open} onClose={p.onClose} label="Add a person" className="w-[520px]">
      <Form {...p} />
    </Dialog>
  );
}

// Changing this text means a new NOTICE_VERSION here and in backend/app/schemas/people.py.
export const NOTICE = [
  "SpectriX Ai will keep your name, your role, where and when you are allowed, and face templates made from up to five photos of you. A template is a list of numbers used to compare faces; the photos themselves are kept small, only so an operator can check a match.",
  "When someone enters a restricted zone, the normal alert is always sent, with a snapshot. If the camera sees that person’s face clearly, it is compared with the registered faces. A likely match shows your name and whether you were allowed there at that time, for an operator to check. Otherwise the alert says unclear match, unknown face or no face evidence, and no name is shown.",
  "Face matching can be wrong, especially on small or turned faces, and it often misses people. An operator checks before acting on it.",
  "Only this browser’s supervisors and administrators can see and change this. People who run the system’s database can also see it.",
  "Joining is voluntary and is not a condition of your work. You can ask to be deleted at any time: your name, face templates, photos and permissions are then erased. Past alerts and their snapshots stay.",
];

function Form({ testOnly, onClose, onRegistered }: Props) {
  const { getToken } = useAuth();
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("staff");
  const [adult, setAdult] = useState(false);
  const [consent, setConsent] = useState(false);
  const [test, setTest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ticks = [!adult && "18 or older", !consent && "agreed", testOnly && !test && "test identity"].filter(Boolean);
    const missing = [!name.trim() && "Enter their name.", ticks.length && `Tick the boxes still empty (${ticks.join(", ")}).`].filter(Boolean);
    if (missing.length) return setError(missing.join(" "));
    setBusy(true);
    setError(null);
    try {
      onRegistered(await registerPerson(await getToken(), name.trim(), role, NOTICE_VERSION, test));
    } catch (err) {
      setError(`The person wasn’t added. ${peopleError(err)}`);
      setBusy(false);
    }
  };
  const check = "mt-3 flex cursor-pointer items-start gap-3 text-[13px] leading-5";
  return (
    <form onSubmit={submit} className="relative max-h-[90dvh] overflow-y-auto p-5" data-testid="register-form">
      <CloseButton onClick={onClose} />
      <h2 className="pr-14 text-[21px] font-semibold leading-[30px]">Add a person</h2>
      <p className="mt-1 text-[13px] text-ui-muted">Next you’ll add a face photo, then choose where and when they may be.</p>
      <label className="mt-4 block text-[13px] font-medium">
        Name
        <input data-autofocus aria-required="true" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" className="mt-2 h-11 w-full rounded-md border border-ui-line bg-ui-control px-3 text-base sm:text-[13px]" />
      </label>
      <fieldset className="mt-4">
        <legend className="text-[13px] font-medium">Role</legend>
        <div className="mt-2 flex gap-2">
          {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
            <label key={r} className={`flex h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-[13px] ${role === r ? "border-ui-accent" : "border-ui-line"}`}>
              <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} className="accent-current" />
              {ROLE_LABEL[r]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-5 rounded-lg bg-ui-control p-4">
        <h3 className="text-[13px] font-semibold">Read this to them first</h3>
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
        They heard or read this and agreed, in person, to face matching.
      </label>
      {testOnly && (
        <label className={`${check} rounded-md bg-ui-warn-bg p-3 text-ui-warn`}>
          <input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-current" />
          This is an authorised test identity with test photos, not a real person. This server accepts nothing else.
        </label>
      )}
      {error && <p role="alert" className="mt-3 text-xs text-ui-danger-text">{error}</p>}
      <div className="mt-6 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={quietButton}>Cancel</button>
        <button type="submit" disabled={busy} className={solidButton}>{busy ? "Adding…" : "Add person"}</button>
      </div>
    </form>
  );
}
