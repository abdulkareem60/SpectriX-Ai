"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Loader, UserPlus, X } from "lucide-react";
import { useAuth } from "../AuthProvider";
import ConfirmDialog from "../console/ConfirmDialog";
import { card, cardTitle } from "../insights/InsightsControls";
import Select from "../Select";
import StatePanel, { quietButton, solidButton } from "../StatePanel";
import PermissionDialog from "./PermissionDialog";
import PrivateImage from "./PrivateImage";
import RegisterDialog, { NOTICE } from "./RegisterDialog";
import { deletePerson, enrolFace, enrolledFaceImage, getSite, giveConsent, listPeople, peopleAudit, removeFace, revokePermission, saveSite, toApiError } from "@/lib/api";
import { cameraName, MONITORED_CAMERA, zoneName } from "@/lib/cameras";
import { LIVE_CAMERAS } from "@/lib/liveControl";
import { NOTICE_VERSION, peopleError, type PermissionState, permissionState, ROLE_LABEL, scheduleText, siteTime } from "@/lib/people";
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
  const active = people.filter((p) => p.status === "active");
  const deleted = people.length - active.length;

  return (
    <>
      <p className="mt-5 max-w-3xl rounded-md bg-ui-control px-3.5 py-2.5 text-xs leading-[18px] text-ui-muted">
        Every restricted-zone entry raises an alert, whoever it is. When the camera sees the person’s face clearly, it is compared with the faces enrolled here, and the alert says who it was and whether they were allowed there at that time. Most ceiling cameras see faces too small to compare; then the alert says so. This list belongs to this browser only.
      </p>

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
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="break-words text-[15px] font-semibold">
                    {p.display_name} {p.role && <span className="ml-1.5 rounded bg-ui-control px-1.5 py-0.5 text-[11px] font-medium text-ui-muted">{ROLE_LABEL[p.role]}</span>}
                  </h3>
                  <p className="mt-1 text-xs leading-[18px] text-ui-muted">
                    {p.face_consent ? `Agreed to face matching ${siteTime(p.consent_given_at, tz)}` : "Agreed only to the retired QR-card pilot. Record their consent before enrolling a face."}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {!p.face_consent && (
                    <button type="button" disabled={busy} className={quietButton} onClick={() => setAsk({ title: `Consent from ${p.display_name}`, body: `Read this to them first. ${NOTICE.join(" ")} Record only if they agreed in person and are 18 or older.`, confirm: "They agreed", go: (t) => giveConsent(t, p.person_id, NOTICE_VERSION) })}>
                      Record consent
                    </button>
                  )}
                  <button type="button" disabled={busy || !CAMERAS.length} className={quietButton} onClick={() => setPermitting(p)}>Give permission</button>
                  <button
                    type="button"
                    disabled={busy}
                    className={`${quietButton} text-ui-danger-text!`}
                    onClick={() => setAsk({ title: `Delete ${p.display_name}?`, body: "Their name, role, face templates, face photos and permissions are erased. This can’t be undone. Past alerts and their snapshots stay; matches to them will show no name.", confirm: "Delete", go: (t) => deletePerson(t, p.person_id) })}
                  >
                    Delete
                  </button>
                </div>
              </div>
              {p.face_consent && <Faces person={p} busy={busy} onRun={run} onRemove={(faceId) => setAsk({ title: "Remove this face photo?", body: "Its template is erased too.", confirm: "Remove", go: (t) => removeFace(t, p.person_id, faceId) })} />}
              <Permissions items={p.permissions} now={now ?? 0} tz={tz} busy={busy} onRevoke={(id) => setAsk({ title: "Revoke this permission?", body: "Recognised entries from now on are flagged as not authorised.", confirm: "Revoke", go: (t) => revokePermission(t, p.person_id, id) })} />
            </li>
          ))}
        </ul>
        {deleted > 0 && <p className="mt-4 text-xs text-ui-muted">{deleted} {deleted === 1 ? "person was" : "people were"} deleted. Their details were erased.</p>}
      </section>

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

function Faces({ person, busy, onRun, onRemove }: { person: Person; busy: boolean; onRun: (go: (token: string) => Promise<unknown>) => Promise<void>; onRemove: (faceId: string) => void }) {
  const file = useRef<HTMLInputElement>(null);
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
        {person.faces.length < MAX_FACES && (
          <button type="button" disabled={busy} onClick={() => file.current?.click()} className={`${quietButton} h-16!`} data-testid="enrol-face">
            <Camera size={15} /> Add face photo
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
            if (photo) void onRun((t) => enrolFace(t, person.person_id, photo));
          }}
        />
      </div>
      <p className="mt-1.5 text-xs text-ui-muted">
        {person.faces.length ? `${person.faces.length} of ${MAX_FACES} photos.` : "No face enrolled: their entries cannot be recognised."} Use a sharp, front-facing photo of them alone, face at least 80 px wide. Two or three photos in different light work better than one.
      </p>
    </div>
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
  if (!items.length) return <p className="mt-3 text-xs text-ui-muted">No permission yet. A recognised entry is flagged as not authorised.</p>;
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
