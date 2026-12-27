"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Circle, FlaskConical, Info, Loader, UserPlus, X } from "lucide-react";
import { useAuth } from "../AuthProvider";
import ConfirmDialog from "../console/ConfirmDialog";
import { card, cardTitle } from "../insights/InsightsControls";
import Select from "../Select";
import StatePanel, { quietButton, solidButton } from "../StatePanel";
import PermissionDialog from "./PermissionDialog";
import PrivateImage from "./PrivateImage";
import RegisterDialog from "./RegisterDialog";
import { deletePerson, enrolFace, enrolledFaceImage, getSite, listPeople, peopleAudit, removeFace, revokePermission, saveSite, toApiError } from "@/lib/api";
import { cameraName, MONITORED_CAMERA, zoneName } from "@/lib/cameras";
import { LIVE_CAMERAS } from "@/lib/liveControl";
import { MEASURED_RATE, peopleError, type PermissionState, permissionState, ROLE_LABEL, scheduleText, siteTime } from "@/lib/people";
import { useNow } from "@/lib/time";
import type { AuditEntry, Permission, Person, Site } from "@/types/people";

const CAMERAS = [...(MONITORED_CAMERA ? [MONITORED_CAMERA.id] : []), ...LIVE_CAMERAS.map((c) => c.id).filter((id) => id !== MONITORED_CAMERA?.id)];
const TIME_ZONES = ["Asia/Karachi", "Asia/Dubai", "Asia/Riyadh", "Europe/London", "UTC"];
const MAX_FACES = 5;
const stateLabel: Record<PermissionState, string> = { active: "Active", upcoming: "Not started", expired: "Expired", revoked: "Revoked" };
const ACTION_TEXT: Record<string, string> = {
  person_registered: "Registered a person",
  face_consent_given: "Recorded consent to face matching",
  person_deleted: "Deleted a person and their face data",
  face_enrolled: "Enrolled a face photo",
  face_removed: "Removed a face photo",
  permission_given: "Gave a permission",
  permission_revoked: "Revoked a permission",
  site_time_zone_set: "Changed the site time zone",
  review_same_person: "Confirmed a face match",
  review_different_person: "Rejected a face match",
  review_cannot_tell: "Reviewed a face match: can’t tell",
};

interface Ask {
  title: string;
  body: string;
  confirm: string;
  go: (token: string) => Promise<unknown>;
}

export default function PeopleManager() {
  const { getToken } = useAuth();
  const now = useNow();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [site, setSite] = useState<Site | null>(null);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [permitting, setPermitting] = useState<Person | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const token = await getToken();
      const [list, s, log] = await Promise.all([listPeople(token), getSite(token), peopleAudit(token)]);
      setPeople(list);
      setSite(s);
      setAudit(log);
      setFailed(null);
    } catch (e) {
      const err = toApiError(e);
      setFailed(err.status === 404 ? "This site’s server doesn’t have Registered people yet. Ask your administrator to update it." : err.message);
    }
  }, [getToken]);
  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  /** Runs a change, then reads everything again so the page always shows what the server saved. */
  const run = async (go: (token: string) => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await go(await getToken());
    } catch (e) {
      setError(`That change wasn’t saved. ${peopleError(e)}`);
    }
    await load();
    setBusy(false);
  };

  if (failed)
    return (
      <section className={`${card} mt-6 p-6`}>
        <StatePanel icon={null} title="Registered people isn’t available" body={failed} action={<button type="button" onClick={() => void load()} className={solidButton}>Try again</button>} />
      </section>
    );
  if (!people || !site) return <p className="mt-6 flex items-center gap-2.5 text-[13px] text-ui-muted" role="status"><Loader size={18} className="animate-spin" /> Loading…</p>;

  const tz = site.time_zone;
  const active = people.filter((p) => p.status === "active" && !p.legacy);
  const legacy = people.filter((p) => p.status === "active" && p.legacy);
  const deleted = people.filter((p) => p.status === "deleted").length;

  return (
    <>
      <ModeBanner site={site} />

      <section className={`${card} mt-6 flex flex-wrap items-end justify-between gap-4 p-4 sm:p-5`} data-testid="site-settings">
        <div>
          <h2 className={cardTitle}>Site time zone</h2>
          <p className="mt-1.5 max-w-xl text-[13px] text-ui-muted">Permission days and hours are checked in this time zone.</p>
        </div>
        <Select label="Time zone" value={tz} disabled={busy} onChange={(v) => void run((t) => saveSite(t, v))} className="w-[220px]">
          {[...new Set([tz, ...TIME_ZONES])].map((z) => <option key={z} value={z}>{z}</option>)}
        </Select>
      </section>

      <section className={`${card} mt-5 p-4 sm:p-5`} aria-labelledby="people-list">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="people-list" className={cardTitle}>People</h2>
          <button type="button" onClick={() => setRegistering(true)} className={solidButton} data-testid="register-person"><UserPlus size={16} /> Register a person</button>
        </div>
        {error && <p role="alert" className="mt-3 rounded-md bg-ui-danger-bg px-3.5 py-2.5 text-xs text-ui-danger-text">{error}</p>}
        {!active.length && <p className="mt-5 text-[13px] text-ui-muted">Nobody is registered in this browser yet.</p>}
        <ul className="mt-4 divide-y divide-ui-line">
          {active.map((p) => (
            <li key={p.person_id} className="py-5 first:pt-1 last:pb-1" data-testid="person">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 sm:flex-1">
                  <h3 className="break-words text-[15px] font-semibold">{p.display_name}</h3>
                  <p className="mt-1 flex flex-wrap gap-1.5">
                    {p.role && <span className="rounded bg-ui-control px-1.5 py-0.5 text-[11px] font-medium text-ui-muted">{ROLE_LABEL[p.role]}</span>}
                    {p.test_identity && <span className="rounded border border-ui-line px-1.5 py-0.5 text-[11px] font-medium text-ui-muted">Test identity</span>}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <button type="button" disabled={busy || !CAMERAS.length} className={quietButton} onClick={() => setPermitting(p)}>Give permission</button>
                  <button
                    type="button"
                    disabled={busy}
                    className={`${quietButton} text-ui-danger-text!`}
                    onClick={() => setAsk({ title: `Delete ${p.display_name}?`, body: "Their name, role, face templates, face photos and permissions are erased. This can’t be undone. Past alerts and their snapshots stay; likely matches to them will show no name.", confirm: "Delete", go: (t) => deletePerson(t, p.person_id) })}
                  >
                    Delete
                  </button>
                </div>
              </div>
              <Readiness person={p} now={now ?? 0} tz={tz} />
              <Faces person={p} available={site.face_matching} busy={busy} onRun={run} onRemove={(faceId) => setAsk({ title: "Remove this face photo?", body: "Its template is erased too.", confirm: "Remove", go: (t) => removeFace(t, p.person_id, faceId) })} />
              <Permissions items={p.permissions} now={now ?? 0} tz={tz} busy={busy} onRevoke={(id) => setAsk({ title: "Revoke this permission?", body: "Likely matches from now on are flagged as not authorised.", confirm: "Revoke", go: (t) => revokePermission(t, p.person_id, id) })} />
            </li>
          ))}
        </ul>
        {deleted > 0 && <p className="mt-4 text-xs text-ui-muted">{deleted} {deleted === 1 ? "person was" : "people were"} deleted. Their details were erased.</p>}
      </section>

      {legacy.length > 0 && (
        <section className={`${card} mt-5 p-4 sm:p-5`} aria-labelledby="legacy-list" data-testid="legacy-records">
          <h2 id="legacy-list" className={cardTitle}>Retired QR-pilot records</h2>
          <p className="mt-1.5 max-w-2xl text-xs leading-[18px] text-ui-muted">
            Kept unchanged so past incidents keep their notes. Names are not shown, the cards no longer work, and these records are never used for face matching. Delete one when it is no longer needed.
          </p>
          <ul className="mt-3 space-y-2">
            {legacy.map((p) => (
              <li key={p.person_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md bg-ui-control px-3.5 py-2 text-xs">
                <span>Registered {siteTime(p.created_at, tz)}</span>
                <span className="text-ui-muted">{p.legacy_card ? "card issued" : "no card"} · {p.permissions.length} {p.permissions.length === 1 ? "permission" : "permissions"}</span>
                <button type="button" disabled={busy} onClick={() => setAsk({ title: "Delete this QR-pilot record?", body: "The stored name, card and permissions are erased. Past incidents and their snapshots stay.", confirm: "Delete", go: (t) => deletePerson(t, p.person_id) })} className="ml-auto h-9 rounded-md px-2 font-medium text-ui-danger-text underline-offset-4 hover:underline">
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={`${card} mt-5 p-4 sm:p-5`} aria-labelledby="people-audit" data-testid="people-audit">
        <h2 id="people-audit" className={cardTitle}>Changes</h2>
        <p className="mt-1.5 text-xs text-ui-muted">Who changed what, newest first. Names are not kept here, so the record survives a deletion.</p>
        {audit.length ? (
          <ul className="mt-3 space-y-1.5 text-xs">
            {audit.slice(0, 30).map((a) => (
              <li key={`${a.at}${a.action}${a.target}`} className="flex flex-wrap gap-x-3 tabular-nums">
                <span className="text-ui-muted">{siteTime(a.at, tz)}</span>
                <span>{ACTION_TEXT[a.action] ?? a.action}</span>
                <span className="text-ui-muted">browser {a.browser_id.slice(0, 8)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-ui-muted">No changes yet.</p>
        )}
      </section>

      <RegisterDialog
        testOnly={site.test_identities_only}
        open={registering}
        onClose={() => setRegistering(false)}
        onRegistered={() => {
          setRegistering(false);
          void load();
        }}
      />
      <PermissionDialog
        person={permitting}
        cameras={CAMERAS}
        timeZone={tz}
        now={now ?? 0}
        onClose={() => setPermitting(null)}
        onGiven={() => {
          setPermitting(null);
          void load();
        }}
      />
      <ConfirmDialog
        open={!!ask}
        title={ask?.title ?? ""}
        body={ask?.body ?? ""}
        confirm={ask?.confirm ?? ""}
        cancel="Keep"
        onCancel={() => setAsk(null)}
        onConfirm={() => {
          const go = ask?.go;
          setAsk(null);
          if (go) void run(go);
        }}
      />
    </>
  );
}

function Faces({ person, available, busy, onRun, onRemove }: { person: Person; available: boolean; busy: boolean; onRun: (go: (token: string) => Promise<unknown>) => Promise<void>; onRemove: (faceId: string) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!available && !person.faces.length)
    return <p className="mt-3 text-xs text-ui-muted">Face photos can’t be added: face matching isn’t set up on this server. Zone alerts work as usual.</p>;
  return (
    <div className="mt-3" data-testid="faces">
      <div className="flex flex-wrap items-center gap-2">
        {person.faces.map((f) => (
          <span key={f.face_id} className="relative">
            <PrivateImage load={faceLoader(person.person_id, f.face_id)} alt={`Enrolled face ${f.width_px} px`} className="size-16 rounded-md" />
            <button type="button" disabled={busy} onClick={() => onRemove(f.face_id)} aria-label="Remove this face photo" className="absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full bg-ui-panel text-ui-muted ring-1 ring-ui-line">
              <X size={13} />
            </button>
          </span>
        ))}
        {person.faces.length < MAX_FACES && available && (
          <button type="button" disabled={busy} aria-describedby={`face-help-${person.person_id}`} onClick={() => file.current?.click()} className={`${quietButton} h-16!`} data-testid="enrol-face">
            <Camera size={15} aria-hidden="true" /> {busy ? "Checking…" : "Add face photo"}
          </button>
        )}
        <input
          ref={file}
          type="file"
          accept="image/jpeg,image/png"
          className="hidden"
          onChange={(e) => {
            const photo = e.target.files?.[0];
            e.target.value = "";
            setProblem(null);
            if (!photo) return;
            if (!["image/jpeg", "image/png"].includes(photo.type)) return setProblem("Choose a JPEG or PNG photo.");
            if (photo.size > 5_000_000) return setProblem("The photo is larger than 5 MB. Use a smaller copy.");
            void onRun((t) => enrolFace(t, person.person_id, photo));
          }}
        />
      </div>
      {problem && <p role="alert" className="mt-1.5 text-xs text-ui-danger-text">{problem}</p>}
      <p id={`face-help-${person.person_id}`} className="mt-1.5 text-xs text-ui-muted">
        A sharp, front-facing photo of them alone, face at least 80 px wide; JPEG or PNG up to 5 MB. Two or three photos in different light work better than one. Photos of the wrong person are refused if they match someone else.
      </p>
    </div>
  );
}

function ModeBanner({ site }: { site: Site }) {
  return (
    <div className="mt-5 max-w-3xl space-y-2" data-testid="people-mode">
      {site.test_identities_only && (
        <p className="flex items-start gap-2 rounded-md bg-ui-warn-bg px-3.5 py-2.5 text-xs leading-[18px] text-ui-warn">
          <FlaskConical size={15} aria-hidden="true" className="mt-px shrink-0" />
          <span><strong className="font-semibold">Test mode.</strong> Register only authorised test identities with test photos. Do not enrol real people on this server.</span>
        </p>
      )}
      <p className="flex items-start gap-2 rounded-md bg-ui-control px-3.5 py-2.5 text-xs leading-[18px] text-ui-muted">
        <Info size={15} aria-hidden="true" className="mt-px shrink-0" />
        <span>
          Every restricted-zone entry raises an alert, whoever it is. {site.face_matching ? "When the camera sees a face clearly, it is compared with the photos enrolled here, and the alert gets a note: likely match, unclear match, unknown face or no face evidence." : "Face matching isn’t set up on this server, so alerts get no face notes."} {MEASURED_RATE} This list belongs to this browser only.
        </span>
      </p>
    </div>
  );
}

/** Three steps before someone's entries can be checked: consent, a face photo, a permission. */
function Readiness({ person, now, tz }: { person: Person; now: number; tz: string }) {
  const live = person.permissions.filter((p) => { const s = permissionState(p, now); return s === "active" || s === "upcoming"; }).length;
  const steps = [
    { done: person.face_consent, text: person.face_consent ? `Consent recorded ${siteTime(person.consent_given_at, tz)}` : "No consent to face matching" },
    { done: person.faces.length > 0, text: person.faces.length ? `${person.faces.length} of ${MAX_FACES} face photos` : "Add a face photo" },
    { done: live > 0, text: live ? `${live} current ${live === 1 ? "permission" : "permissions"}` : "No current permission: a likely match is flagged as not authorised" },
  ];
  return (
    <ol className="mt-3 flex flex-col gap-1 text-xs sm:flex-row sm:flex-wrap sm:gap-x-5" aria-label="Setup">
      {steps.map((s, i) => (
        <li key={i} className={`flex items-center gap-1.5 ${s.done ? "text-ui-text" : "text-ui-muted"}`}>
          {s.done ? <CheckCircle2 size={14} aria-hidden="true" className="text-ui-ok" /> : <Circle size={14} aria-hidden="true" />}
          <span className="sr-only">{s.done ? "Done: " : "To do: "}</span>
          {s.text}
        </li>
      ))}
    </ol>
  );
}

/** A stable loader per face, so the image is fetched once. */
const loaders = new Map<string, (token: string, signal: AbortSignal) => Promise<Blob | null>>();
function faceLoader(personId: string, faceId: string) {
  const key = `${personId}/${faceId}`;
  if (!loaders.has(key)) loaders.set(key, (token, signal) => enrolledFaceImage(token, personId, faceId, signal));
  return loaders.get(key)!;
}

function Permissions({ items, now, tz, busy, onRevoke }: { items: Permission[]; now: number; tz: string; busy: boolean; onRevoke: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <ul className="mt-3 space-y-2">
      {items.map((p) => {
        const state = permissionState(p, now);
        return (
          <li key={p.permission_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md bg-ui-control px-3.5 py-2 text-xs" data-testid="permission">
            <span className={`font-semibold ${state === "active" ? "text-ui-ok" : "text-ui-muted"}`}>{stateLabel[state]}</span>
            <span>{cameraName(p.camera_id)} · {zoneName(p.zone_id)}</span>
            <span className="text-ui-muted">{scheduleText(p)}</span>
            <span className="tabular-nums text-ui-muted">{siteTime(p.valid_from, tz)} to {siteTime(p.expires_at, tz)}</span>
            {p.legacy && <span className="text-ui-muted">(from the QR pilot)</span>}
            {(state === "active" || state === "upcoming") && (
              <button type="button" disabled={busy} onClick={() => onRevoke(p.permission_id)} className="ml-auto h-9 rounded-md px-2 font-medium text-ui-accent underline-offset-4 hover:underline">Revoke</button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
