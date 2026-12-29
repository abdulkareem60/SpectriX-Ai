"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, ChevronRight, FlaskConical, Info, Loader, MapPin, UserPlus, X } from "lucide-react";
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
import { RATE_SHORT, peopleError, type PermissionState, permissionState, ROLE_LABEL, scheduleText, siteTime } from "@/lib/people";
import { useNow } from "@/lib/time";
import type { AuditEntry, Permission, Person, Site } from "@/types/people";

const CAMERAS = [...(MONITORED_CAMERA ? [MONITORED_CAMERA.id] : []), ...LIVE_CAMERAS.map((c) => c.id).filter((id) => id !== MONITORED_CAMERA?.id)];
const TIME_ZONES = ["Asia/Karachi", "Asia/Dubai", "Asia/Riyadh", "Europe/London", "UTC"];
const MAX_FACES = 5;
const PHOTO_HINT = "A sharp, front-facing photo of them alone, face at least 80 px wide (JPEG or PNG, up to 5 MB).";
const stateLabel: Record<PermissionState, string> = { active: "Active", upcoming: "Starts later", expired: "Expired", revoked: "Revoked" };
const ACTION_TEXT: Record<string, string> = {
  person_registered: "Added a person",
  face_consent_given: "Recorded consent to face matching",
  person_deleted: "Deleted a person and their face data",
  face_enrolled: "Added a face photo",
  face_removed: "Removed a face photo",
  permission_given: "Allowed a zone",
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

/** What a person still needs before their entries can be checked, in order. One thing at a time. */
type Next = "consent" | "photo" | "permission" | "ready";
function nextStep(p: Person, live: Permission[], faceMatching: boolean): Next {
  if (!p.face_consent) return "consent";
  if (!p.faces.length && faceMatching) return "photo";
  if (!live.length) return "permission";
  return "ready";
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
  const [focusNext, setFocusNext] = useState<string | null>(null); // a person whose next step should take focus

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
  useEffect(() => {
    if (!focusNext || !people) return;
    const el = document.querySelector<HTMLElement>(`[data-next-step="${focusNext}"]`) ?? document.querySelector<HTMLElement>(`[data-status-of="${focusNext}"]`);
    if (el) {
      el.focus();
      queueMicrotask(() => setFocusNext(null));
    }
  }, [focusNext, people]);

  /** Runs a change, then reads everything again so the page always shows what the server saved. */
  const run = async (go: (token: string) => Promise<unknown>, then?: string) => {
    setBusy(true);
    setError(null);
    try {
      await go(await getToken());
    } catch (e) {
      setError(`That change wasn’t saved. ${peopleError(e)}`);
    }
    await load();
    setBusy(false);
    if (then) setFocusNext(then);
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
  const t = now ?? 0;

  return (
    <>
      <section className={`${card} mt-6 p-4 sm:p-5`} aria-labelledby="people-list">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="people-list" className={cardTitle}>People{active.length ? <span className="ml-1.5 font-normal text-ui-muted">{active.length}</span> : null}</h2>
          <button type="button" onClick={() => setRegistering(true)} className={solidButton} data-testid="register-person"><UserPlus size={16} aria-hidden="true" /> Add a person</button>
        </div>

        <div className="mt-3 max-w-3xl space-y-1.5 text-[13px] leading-5" data-testid="people-mode">
          <p className="text-ui-muted">
            Every restricted-zone entry raises an alert, whoever it is. {site.face_matching ? "Face matching only adds a note to the alert, for an operator to check." : "Face matching isn’t set up on this server, so alerts get no face note and photos can’t be added."}
          </p>
          {site.face_matching && (
            <p className="flex items-start gap-2" data-testid="people-limit">
              <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-ui-muted" />
              <span><strong className="font-semibold">Face matching is unreliable so far:</strong> {RATE_SHORT}</span>
            </p>
          )}
          {site.test_identities_only && (
            <p className="flex items-start gap-2 text-ui-warn">
              <FlaskConical size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span><strong className="font-semibold">Test mode:</strong> add only authorised test identities with test photos.</span>
            </p>
          )}
        </div>

        {error && <p role="alert" className="mt-3 rounded-md bg-ui-danger-bg px-3.5 py-2.5 text-xs text-ui-danger-text">{error}</p>}
        {!active.length ? (
          <p className="mt-5 text-[13px] text-ui-muted">Nobody is added yet. Add a person to start.</p>
        ) : (
          <ul className="mt-4 divide-y divide-ui-line border-t border-ui-line">
            {active.map((p) => (
              <PersonRow
                key={p.person_id}
                person={p}
                now={t}
                tz={tz}
                faceMatching={site.face_matching}
                busy={busy}
                onRun={run}
                onPermit={() => setPermitting(p)}
                onAsk={setAsk}
              />
            ))}
          </ul>
        )}
        {deleted > 0 && <p className="mt-4 text-xs text-ui-muted">{deleted} {deleted === 1 ? "person was" : "people were"} deleted. Their details were erased.</p>}
      </section>

      <details className={`${card} group mt-5`} data-testid="people-more">
        <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-xl px-4 text-[13px] font-semibold sm:px-5 [&::-webkit-details-marker]:hidden">
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-90" />
          More details
          <span className="font-normal text-ui-muted">time zone, history{legacy.length ? `, ${legacy.length} retired QR ${legacy.length === 1 ? "record" : "records"}` : ""}</span>
        </summary>
        <div className="space-y-6 border-t border-ui-line px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-end justify-between gap-4" data-testid="site-settings">
            <div>
              <h3 className="text-[13px] font-semibold">Site time zone</h3>
              <p className="mt-1 text-xs text-ui-muted">Permission days and hours are checked in this time zone.</p>
            </div>
            <Select label="Time zone" value={tz} disabled={busy} onChange={(v) => void run((tk) => saveSite(tk, v))} className="w-[220px]">
              {[...new Set([tz, ...TIME_ZONES])].map((z) => <option key={z} value={z}>{z}</option>)}
            </Select>
          </div>

          {legacy.length > 0 && (
            <div data-testid="legacy-records">
              <h3 className="text-[13px] font-semibold">Retired QR-pilot records</h3>
              <p className="mt-1 max-w-2xl text-xs leading-[18px] text-ui-muted">Kept so past incidents keep their notes. Names are hidden, the cards no longer work, and these are never used for face matching.</p>
              <ul className="mt-2 space-y-2">
                {legacy.map((p) => (
                  <li key={p.person_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md bg-ui-control px-3.5 py-1.5 text-xs">
                    <span>Added {siteTime(p.created_at, tz)}</span>
                    <span className="text-ui-muted">{p.legacy_card ? "card issued" : "no card"} · {p.permissions.length} {p.permissions.length === 1 ? "permission" : "permissions"}</span>
                    <button type="button" disabled={busy} onClick={() => setAsk({ title: "Delete this QR-pilot record?", body: "The stored name, card and permissions are erased. Past incidents and their snapshots stay.", confirm: "Delete", go: (tk) => deletePerson(tk, p.person_id) })} className="ml-auto h-9 rounded-md px-2 font-medium text-ui-danger-text underline-offset-4 hover:underline">
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div data-testid="people-audit">
            <h3 className="text-[13px] font-semibold">History</h3>
            <p className="mt-1 text-xs text-ui-muted">Who changed what, newest first. Names aren’t kept here, so the history survives a deletion. Only this browser can see this page’s people.</p>
            {audit.length ? (
              <ul className="mt-2 space-y-1.5 text-xs">
                {audit.slice(0, 30).map((a) => (
                  <li key={`${a.at}${a.action}${a.target}`} className="flex flex-wrap gap-x-3 tabular-nums">
                    <span className="text-ui-muted">{siteTime(a.at, tz)}</span>
                    <span>{ACTION_TEXT[a.action] ?? a.action}</span>
                    <span className="text-ui-muted">browser {a.browser_id.slice(0, 8)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-ui-muted">No changes yet.</p>
            )}
          </div>
        </div>
      </details>

      <RegisterDialog
        testOnly={site.test_identities_only}
        open={registering}
        onClose={() => setRegistering(false)}
        onRegistered={(p) => {
          setRegistering(false);
          void load().then(() => setFocusNext(p.person_id));
        }}
      />
      <PermissionDialog
        person={permitting}
        cameras={CAMERAS}
        timeZone={tz}
        now={t}
        onClose={() => setPermitting(null)}
        onGiven={() => {
          const id = permitting?.person_id ?? null;
          setPermitting(null);
          void load().then(() => setFocusNext(id));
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

interface RowProps {
  person: Person;
  now: number;
  tz: string;
  faceMatching: boolean;
  busy: boolean;
  onRun: (go: (token: string) => Promise<unknown>, then?: string) => Promise<void>;
  onPermit: () => void;
  onAsk: (a: Ask) => void;
}

/** One person: who they are, one line on where they stand, and the one thing to do next. Everything else is in "More details". */
function PersonRow({ person: p, now, tz, faceMatching, busy, onRun, onPermit, onAsk }: RowProps) {
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const live = p.permissions.filter((x) => { const s = permissionState(x, now); return s === "active" || s === "upcoming"; });
  const next = nextStep(p, live, faceMatching);
  const canAddPhoto = faceMatching && p.face_consent && p.faces.length < MAX_FACES;
  const pickPhoto = () => file.current?.click();
  const allowed = live[0] ? `${zoneName(live[0].zone_id)} (${cameraName(live[0].camera_id)}), ${scheduleText(live[0])}${live.length > 1 ? ` and ${live.length - 1} more` : ""}` : "";
  const deleteAsk = () =>
    onAsk({ title: `Delete ${p.display_name}?`, body: "Their name, role, face photos and templates, and permissions are erased. This can’t be undone. Past alerts and their snapshots stay, and any match to them shows no name.", confirm: "Delete", go: (t) => deletePerson(t, p.person_id) });

  return (
    <li className="py-4" data-testid="person">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 sm:flex-1">
          <h3 className="break-words text-[15px] font-semibold">{p.display_name}</h3>
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ui-muted">
            {p.role && <span>{ROLE_LABEL[p.role]}</span>}
            {p.test_identity && <span className="rounded border border-ui-line px-1.5 py-px text-[11px] font-medium">Test identity</span>}
            <span aria-hidden="true">·</span>
            <span>{p.faces.length} {p.faces.length === 1 ? "photo" : "photos"}</span>
          </p>
          <p tabIndex={-1} data-status-of={p.person_id} className="mt-2 flex items-start gap-1.5 text-[13px] leading-5 outline-none" data-testid="person-status">
            {next === "ready" ? (
              <>
                <CheckCircle2 size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-ui-ok" />
                <span><span className="font-medium">Ready.</span> Allowed in {allowed}.</span>
              </>
            ) : next === "photo" ? (
              <span className="text-ui-muted"><span className="font-medium text-ui-text">Next: add a face photo.</span> {PHOTO_HINT}</span>
            ) : next === "permission" ? (
              <span className="text-ui-muted"><span className="font-medium text-ui-text">Next: choose where and when they may be.</span> Until then, a likely match to them is flagged as not authorised.</span>
            ) : (
              <span className="text-ui-muted"><span className="font-medium text-ui-text">Consent was given to an older notice.</span> To use face matching, delete this record and add them again.</span>
            )}
          </p>
        </div>
        {(next === "photo" || next === "permission") && <div className="flex shrink-0 flex-wrap gap-2">
          {next === "photo" && (
            <button type="button" data-next-step={p.person_id} disabled={busy} onClick={pickPhoto} className={solidButton} data-testid="enrol-face">
              <Camera size={16} aria-hidden="true" /> {busy ? "Checking…" : "Add face photo"}
            </button>
          )}
          {next === "permission" && (
            <button type="button" data-next-step={p.person_id} disabled={busy || !CAMERAS.length} onClick={onPermit} className={solidButton} data-testid="give-permission">
              <MapPin size={16} aria-hidden="true" /> Choose zone and hours
            </button>
          )}
        </div>}
      </div>
      <input
        ref={file}
        type="file"
        accept="image/jpeg,image/png"
        className="hidden"
        aria-label={`Face photo of ${p.display_name}`}
        onChange={(e) => {
          const photo = e.target.files?.[0];
          e.target.value = "";
          setProblem(null);
          if (!photo) return;
          if (!["image/jpeg", "image/png"].includes(photo.type)) return setProblem("Choose a JPEG or PNG photo.");
          if (photo.size > 5_000_000) return setProblem("The photo is larger than 5 MB. Use a smaller copy.");
          void onRun((t) => enrolFace(t, p.person_id, photo), p.person_id);
        }}
      />
      {problem && <p role="alert" className="mt-2 text-xs text-ui-danger-text">{problem}</p>}

      <details className="group/more mt-2" data-testid="person-more">
        <summary className="inline-flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-md text-xs font-medium text-ui-accent [&::-webkit-details-marker]:hidden">
          <ChevronRight size={14} aria-hidden="true" className="transition-transform group-open/more:rotate-90" />
          More details<span className="sr-only"> about {p.display_name}</span>
        </summary>
        <div className="mt-2 space-y-4 rounded-lg bg-ui-control p-3.5 text-xs sm:p-4">
          <div data-testid="faces">
            <h4 className="font-semibold">Face photos <span className="font-normal text-ui-muted">{p.faces.length} of {MAX_FACES}</span></h4>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {p.faces.map((f) => (
                <span key={f.face_id} className="relative">
                  <PrivateImage load={faceLoader(p.person_id, f.face_id)} alt={`Enrolled face ${f.width_px} px`} className="size-16 rounded-md" />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onAsk({ title: "Remove this face photo?", body: "Its template is erased too.", confirm: "Remove", go: (t) => removeFace(t, p.person_id, f.face_id) })}
                    aria-label="Remove this face photo"
                    className="absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full bg-ui-panel text-ui-muted ring-1 ring-ui-line"
                  >
                    <X size={13} />
                  </button>
                </span>
              ))}
              {canAddPhoto && next !== "photo" && (
                <button type="button" disabled={busy} onClick={pickPhoto} className={`${quietButton} h-16! bg-ui-panel!`}>
                  <Camera size={15} aria-hidden="true" /> {busy ? "Checking…" : "Add another"}
                </button>
              )}
            </div>
            <p className="mt-1.5 text-ui-muted">{faceMatching ? `${PHOTO_HINT} Two or three photos in different light work better than one.` : "Face matching isn’t set up on this server, so photos can’t be added."}</p>
          </div>

          <div data-testid="permissions">
            <h4 className="font-semibold">Where and when they may be</h4>
            {p.permissions.length ? (
              <ul className="mt-2 space-y-1.5">
                {p.permissions.map((x) => {
                  const state = permissionState(x, now);
                  return (
                    <li key={x.permission_id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md bg-ui-panel px-3 py-1.5" data-testid="permission">
                      <span className={`font-semibold ${state === "active" ? "text-ui-ok" : "text-ui-muted"}`}>{stateLabel[state]}</span>
                      <span>{zoneName(x.zone_id)} · {cameraName(x.camera_id)}</span>
                      <span className="text-ui-muted">{scheduleText(x)}</span>
                      <span className="tabular-nums text-ui-muted">until {siteTime(x.expires_at, tz)}</span>
                      {(state === "active" || state === "upcoming") && (
                        <button type="button" disabled={busy} onClick={() => onAsk({ title: "Revoke this permission?", body: "From now on, a likely match in this zone is flagged as not authorised.", confirm: "Revoke", go: (t) => revokePermission(t, p.person_id, x.permission_id) })} className="ml-auto h-8 rounded-md px-1.5 font-medium text-ui-accent underline-offset-4 hover:underline">
                          Revoke
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-1 text-ui-muted">None yet.</p>
            )}
            {next !== "permission" && p.face_consent && (
              <button type="button" disabled={busy || !CAMERAS.length} onClick={onPermit} className={`${quietButton} mt-2 bg-ui-panel!`}>
                <MapPin size={15} aria-hidden="true" /> Allow another zone or time
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ui-line pt-3">
            <p className="text-ui-muted">{p.face_consent ? `Consent recorded ${siteTime(p.consent_given_at, tz)}.` : "No consent to the current notice."} They can ask to be deleted at any time.</p>
            <button type="button" disabled={busy} onClick={deleteAsk} className={`${quietButton} bg-ui-panel! text-ui-danger-text!`}>
              Delete person
            </button>
          </div>
        </div>
      </details>
    </li>
  );
}

/** A stable loader per face, so the image is fetched once. */
const loaders = new Map<string, (token: string, signal: AbortSignal) => Promise<Blob | null>>();
function faceLoader(personId: string, faceId: string) {
  const key = `${personId}/${faceId}`;
  if (!loaders.has(key)) loaders.set(key, (token, signal) => enrolledFaceImage(token, personId, faceId, signal));
  return loaders.get(key)!;
}
