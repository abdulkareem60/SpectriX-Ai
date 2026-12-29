"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../AuthProvider";
import Dialog, { CloseButton } from "../console/Dialog";
import Select from "../Select";
import { quietButton, solidButton } from "../StatePanel";
import { useZones } from "../zones/useZones";
import { givePermission } from "@/lib/api";
import { cameraName } from "@/lib/cameras";
import { DAY_LABEL, peopleError, siteInputToIso, toSiteInput } from "@/lib/people";
import type { Permission, Person } from "@/types/people";
import type { Zone } from "@/types/zone";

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
    <Dialog open={!!p.person} onClose={p.onClose} label="Where and when they may be" className="w-[520px]">
      {p.person && <Form {...p} person={p.person} />}
    </Dialog>
  );
}

/** Reports one camera's zones, so the form can offer every zone in one list ("Server room · Main camera"). */
function CameraZones({ cameraId, onZones }: { cameraId: string; onZones: (cameraId: string, zones: Zone[] | null) => void }) {
  const { state } = useZones(cameraId);
  useEffect(() => onZones(cameraId, state.phase === "ready" ? state.zones : state.phase === "error" ? [] : null), [cameraId, state, onZones]);
  return null;
}

const dateText = (iso: string | null, timeZone: string) =>
  iso ? new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)) : "—";

function Form({ person, cameras, timeZone, now, onClose, onGiven }: Props & { person: Person }) {
  const { getToken } = useAuth();
  const [byCamera, setByCamera] = useState<Record<string, Zone[] | null>>({});
  const [place, setPlace] = useState("");
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4]);
  const [anyTime, setAnyTime] = useState(false);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [from, setFrom] = useState(() => toSiteInput(now, timeZone));
  const [to, setTo] = useState(() => toSiteInput(now + 30 * DAY, timeZone));
  const [editDates, setEditDates] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onZones = useCallback((cameraId: string, zones: Zone[] | null) => setByCamera((m) => (m[cameraId] === zones ? m : { ...m, [cameraId]: zones })), []);
  const places = cameras.flatMap((c) => (byCamera[c] ?? []).map((z) => ({ key: `${c}/${z.zone_id}`, cameraId: c, zoneId: z.zone_id, label: `${z.name} · ${cameraName(c)}` })));
  const loading = cameras.some((c) => byCamera[c] === undefined || byCamera[c] === null);
  const chosen = places.find((x) => x.key === place) ?? places[0];
  const [fromIso, toIso] = [siteInputToIso(from, timeZone), siteInputToIso(to, timeZone)];
  const problem = !chosen
    ? loading ? null : "Draw a restricted zone on the Zones page first."
    : !days.length
      ? "Choose at least one day."
      : !anyTime && start === end
        ? "The start and end hours must differ."
        : !fromIso || !toIso
          ? "Choose the start and the end date."
          : Date.parse(toIso) <= Date.parse(fromIso)
            ? "The end date must be after the start."
            : Date.parse(toIso) <= now
              ? "The end date has already passed."
              : Date.parse(toIso) - Date.parse(fromIso) > 366 * DAY
                ? "A permission can last at most 366 days. Add a new one when it ends."
                : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) return setError(problem);
    if (!chosen || !fromIso || !toIso) return;
    setBusy(true);
    setError(null);
    try {
      const hours = anyTime ? { start: "00:00", end: "24:00" } : { start, end };
      onGiven(await givePermission(await getToken(), person.person_id, { camera_id: chosen.cameraId, zone_id: chosen.zoneId, days, ...hours, valid_from: fromIso, expires_at: toIso }));
    } catch (err) {
      setError(`That wasn’t saved. ${peopleError(err)}`);
      setBusy(false);
    }
  };
  const input = "mt-2 h-11 w-full rounded-md border border-ui-line bg-ui-control px-3 text-base sm:text-[13px]";
  return (
    <form onSubmit={submit} className="relative max-h-[90dvh] overflow-y-auto p-5" data-testid="permission-form">
      {cameras.map((c) => <CameraZones key={c} cameraId={c} onZones={onZones} />)}
      <CloseButton onClick={onClose} />
      <h2 className="break-words pr-14 text-[21px] font-semibold leading-[30px]">Where and when may {person.display_name} be?</h2>
      <p className="mt-1.5 text-[13px] leading-5 text-ui-muted">Their entries always raise an alert. This only decides whether a likely match is flagged.</p>

      <Select label="Zone" labelled value={chosen?.key ?? ""} onChange={setPlace} disabled={!places.length} className="mt-5">
        {places.length ? places.map((x) => <option key={x.key} value={x.key}>{x.label}</option>) : <option value="">{loading ? "Loading zones…" : "No zones yet"}</option>}
      </Select>

      <fieldset className="mt-5">
        <legend className="text-[13px] font-medium">Days</legend>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {DAY_LABEL.map((d, i) => {
            const on = days.includes(i);
            return (
              <button key={d} type="button" aria-pressed={on} onClick={() => setDays(on ? days.filter((x) => x !== i) : [...days, i].sort())} className={`h-10 w-12 rounded-md border text-xs font-medium ${on ? "border-ui-accent bg-ui-accent/10 text-ui-accent" : "border-ui-line text-ui-muted"}`}>
                {d}
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="mt-5">
        <legend className="text-[13px] font-medium">Hours <span className="font-normal text-ui-muted">({timeZone})</span></legend>
        <label className="mt-2 flex cursor-pointer items-center gap-2.5 text-[13px]">
          <input type="checkbox" checked={anyTime} onChange={(e) => setAnyTime(e.target.checked)} className="size-4 accent-current" /> Any time of day
        </label>
        {!anyTime && (
          <div className="mt-3 grid grid-cols-2 gap-4">
            <label className="text-[13px] font-medium">From<input type="time" required value={start} onChange={(e) => setStart(e.target.value)} className={input} /></label>
            <label className="text-[13px] font-medium">Until<input type="time" required value={end} onChange={(e) => setEnd(e.target.value)} className={input} /></label>
          </div>
        )}
        {!anyTime && end < start && <p className="mt-2 text-xs text-ui-muted">Overnight: from {start} on the chosen days until {end} the next morning.</p>}
      </fieldset>

      <div className="mt-5 text-[13px]">
        <p>
          <span className="font-medium">Valid</span> <span className="text-ui-muted">from {dateText(fromIso, timeZone)} until {dateText(toIso, timeZone)}</span>{" "}
          <button type="button" aria-expanded={editDates} onClick={() => setEditDates(!editDates)} className="h-9 rounded-md px-1 font-medium text-ui-accent underline-offset-4 hover:underline">
            {editDates ? "Done" : "Change dates"}
          </button>
        </p>
        {editDates && (
          <div className="mt-2 grid gap-4 sm:grid-cols-2">
            <label className="font-medium">Starts<input type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} className={input} /></label>
            <label className="font-medium">Ends<input type="datetime-local" required value={to} onChange={(e) => setTo(e.target.value)} className={input} /></label>
          </div>
        )}
      </div>

      <p className="mt-3 min-h-4 text-xs text-ui-danger-text" role="alert">{error ?? problem}</p>
      <div className="mt-3 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={quietButton}>Cancel</button>
        <button type="submit" disabled={busy} className={solidButton}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}
