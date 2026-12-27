"use client";

import { useState } from "react";
import { useAuth } from "../AuthProvider";
import Dialog, { CloseButton } from "../console/Dialog";
import Select from "../Select";
import { quietButton, solidButton } from "../StatePanel";
import { useZones } from "../zones/useZones";
import { givePermission } from "@/lib/api";
import { cameraName } from "@/lib/cameras";
import { DAY_LABEL, peopleError, siteInputToIso, toSiteInput } from "@/lib/people";
import type { Permission, Person } from "@/types/people";

const DAY = 86_400_000;

interface Props {
  person: Person | null;
  cameras: string[];
  timeZone: string;
  now: number;
  onClose: () => void;
  onGiven: (p: Permission) => void;
}

/** One zone on one camera, on chosen days and hours, from a start to an expiry (at most 366 days). */
export default function PermissionDialog(p: Props) {
  return (
    <Dialog open={!!p.person} onClose={p.onClose} label="Give permission" className="w-[520px]">
      {p.person && <Form {...p} person={p.person} />}
    </Dialog>
  );
}

function Form({ person, cameras, timeZone, now, onClose, onGiven }: Props & { person: Person }) {
  const { getToken } = useAuth();
  const [cameraId, setCameraId] = useState(cameras[0] ?? "");
  const zones = useZones(cameraId);
  const list = zones.state.phase === "ready" ? zones.state.zones : [];
  const [zonePick, setZoneId] = useState("");
  const zoneId = list.some((z) => z.zone_id === zonePick) ? zonePick : (list[0]?.zone_id ?? "");
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4]);
  const [anyTime, setAnyTime] = useState(false);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [from, setFrom] = useState(() => toSiteInput(now, timeZone));
  const [to, setTo] = useState(() => toSiteInput(now + 30 * DAY, timeZone));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fromIso, toIso] = [siteInputToIso(from, timeZone), siteInputToIso(to, timeZone)];
  const problem = !zoneId
    ? "Save a restricted zone on this camera first."
    : !days.length
      ? "Choose at least one day."
      : !anyTime && start === end
        ? "The start and end hours must differ."
        : !fromIso || !toIso
          ? "Choose the start and the expiry."
          : Date.parse(toIso) <= Date.parse(fromIso)
            ? "The expiry must be after the start."
            : Date.parse(toIso) <= now
              ? "The expiry has already passed."
              : Date.parse(toIso) - Date.parse(fromIso) > 366 * DAY
                ? "A permission can last at most 366 days. Give a new one when it ends."
                : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem || !fromIso || !toIso) return;
    setBusy(true);
    setError(null);
    try {
      const hours = anyTime ? { start: "00:00", end: "24:00" } : { start, end };
      onGiven(await givePermission(await getToken(), person.person_id, { camera_id: cameraId, zone_id: zoneId, days, ...hours, valid_from: fromIso, expires_at: toIso }));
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
      <p className="mt-1.5 text-[13px] leading-5 text-ui-muted">Times are the site’s ({timeZone}). Their entries still raise an alert; this decides whether a recognised entry is flagged.</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Select label="Camera" labelled value={cameraId} onChange={setCameraId}>
          {cameras.map((c) => <option key={c} value={c}>{cameraName(c)}</option>)}
        </Select>
        <Select label="Zone" labelled value={zoneId} onChange={setZoneId} disabled={!list.length}>
          {list.length ? list.map((z) => <option key={z.zone_id} value={z.zone_id}>{z.name}</option>) : <option value="">{zones.state.phase === "loading" ? "Loading…" : "No zones"}</option>}
        </Select>
      </div>
      <fieldset className="mt-5">
        <legend className="text-[13px] font-medium">Days</legend>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {DAY_LABEL.map((d, i) => {
            const on = days.includes(i);
            return (
              <button key={d} type="button" aria-pressed={on} onClick={() => setDays(on ? days.filter((x) => x !== i) : [...days, i].sort())} className={`h-9 w-12 rounded-md border text-xs font-medium ${on ? "border-ui-accent text-ui-accent" : "border-ui-line text-ui-muted"}`}>
                {d}
              </button>
            );
          })}
        </div>
      </fieldset>
      <label className="mt-4 flex cursor-pointer items-center gap-2.5 text-[13px]">
        <input type="checkbox" checked={anyTime} onChange={(e) => setAnyTime(e.target.checked)} className="size-4 accent-current" /> Any time of day
      </label>
      {!anyTime && (
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className="text-[13px] font-medium">From<input type="time" required value={start} onChange={(e) => setStart(e.target.value)} className={input} /></label>
          <label className="text-[13px] font-medium">Until<input type="time" required value={end} onChange={(e) => setEnd(e.target.value)} className={input} /></label>
        </div>
      )}
      {!anyTime && end < start && <p className="mt-2 text-xs text-ui-muted">Overnight: from {start} on the chosen days until {end} the next morning.</p>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="text-[13px] font-medium">Starts<input type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} className={input} /></label>
        <label className="text-[13px] font-medium">Expires<input type="datetime-local" required value={to} onChange={(e) => setTo(e.target.value)} className={input} /></label>
      </div>
      <p className="mt-3 min-h-4 text-xs text-ui-danger-text" role="alert">{error ?? problem}</p>
      <div className="mt-4 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={quietButton}>Cancel</button>
        <button type="submit" disabled={busy || !!problem} className={solidButton}>{busy ? "Saving…" : "Give permission"}</button>
      </div>
    </form>
  );
}
