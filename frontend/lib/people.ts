"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useConsoleData } from "@/components/console/ConsoleData";
import type { Incident } from "@/types/incident";
import type { IdentityStatus, IncidentIdentity, Permission, PermissionResult, Role } from "@/types/people";
import { listIdentities, toApiError } from "./api";

export const NOTICE_VERSION = "2026-12-27"; // must match backend/app/schemas/people.py

export const ROLE_LABEL: Record<Role, string> = { staff: "Staff", contractor: "Contractor" };
export const DAY_LABEL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Measured on test footage (docs/requirements.md §9). Shown wherever a match is shown, until a real-camera test replaces it. */
export const MEASURED_RATE = "In testing, automatic face matching recognised 1 of 6 entries by enrolled people. Treat every match as a lead to check, not proof.";
/** The same limitation, as a short line for the top of a page or panel. */
export const RATE_SHORT = "in testing it recognised only 1 of 6 entries by enrolled people. Treat a match as a lead to check, not proof.";

export type IdentityTone = "likely" | "exception" | "unclear" | "unknown" | "none" | "rejected";
export interface IdentityTag {
  label: string;
  tone: IdentityTone;
}

/** The words for lists and badges. A machine match is "likely", never certain; never a name (lists can be seen over a shoulder). */
export function identityTag(i: IncidentIdentity): IdentityTag {
  if (i.evidence === "legacy_qr") return { label: "Retired QR note", tone: "none" };
  if (i.reason === "operator_rejected") return { label: "Match rejected", tone: "rejected" };
  if (i.status === "identified") {
    if (i.policy_exception) return { label: "Likely match · not authorised", tone: "exception" };
    return { label: i.permission === "authorised" ? "Likely match · authorised" : "Likely match", tone: "likely" };
  }
  if (!(i.status in IDENTITY_LABEL)) return { label: "Face check", tone: "none" }; // an older or newer API: never guess
  return { label: IDENTITY_LABEL[i.status], tone: i.status === "uncertain" ? "unclear" : i.status === "unknown" ? "unknown" : "none" };
}
export const identityLabel = (i: IncidentIdentity): string => identityTag(i).label;
export const IDENTITY_LABEL: Record<IdentityStatus, string> = {
  identified: "Likely match",
  uncertain: "Unclear match",
  unknown: "Unknown face",
  no_evidence: "No face evidence",
};

export const PERMISSION_TEXT: Record<PermissionResult, string> = {
  authorised: "They were authorised for this zone at that time.",
  wrong_zone: "They are authorised for other zones on this camera, not this one.",
  outside_hours: "Their permission for this zone does not cover this day or time.",
  not_started: "Their permission for this zone had not started yet.",
  expired: "Their permission for this zone had expired.",
  revoked: "Their permission for this zone had been revoked.",
  no_permission: "They have no permission for this zone.",
};

const REASON_TEXT: Record<string, string> = {
  match: "The face matched one registered person clearly, and no one else came close.",
  low_score: "The face resembles a registered person, but not closely enough to name them.",
  close_to_another_person: "The face resembles two registered people about equally.",
  one_sample: "Only one view of the face was clear, so a stricter match is needed and it was not reached.",
  conflicting_entries: "Entries on this incident were matched to different people.",
  no_match: "A face was seen and it does not match anyone registered. It may be someone not registered, or a registered person the camera saw poorly.",
  no_one_enrolled: "Nobody had an enrolled face when this happened.",
  no_face: "The camera did not see this person’s face clearly enough (turned away, covered or too far).",
  face_too_small: "The face was too small in the picture to compare. A camera closer to head height would help.",
  people_overlap: "Another person was too close to tell whose face was whose.",
  track_lost: "The camera lost the person before it could see their face.",
  model_mismatch: "The camera uses a different face model from the server, so its faces were not compared.",
  not_reported: "No face check arrived from the camera for this entry.",
  person_deleted: "The matched person’s record was deleted, so their name is no longer shown.",
  operator_rejected: "An operator compared the faces and did not confirm the match.",
  legacy_qr: "From the retired QR-card pilot. A printed card does not prove who entered, so no name is shown.",
};
export const reasonText = (reason: string): string => REASON_TEXT[reason] ?? "The person who entered could not be identified.";

export type PermissionState = "active" | "upcoming" | "expired" | "revoked";
export function permissionState(p: Permission, now: number): PermissionState {
  if (p.revoked_at) return "revoked";
  if (now < Date.parse(p.valid_from)) return "upcoming";
  return now < Date.parse(p.expires_at) ? "active" : "expired";
}

/** "Mon–Fri, 09:00–17:00" style text. */
export function scheduleText(p: Pick<Permission, "days" | "start" | "end">): string {
  const days = p.days.length === 7 ? "Every day" : p.days.join(",") === "0,1,2,3,4" ? "Mon–Fri" : p.days.map((d) => DAY_LABEL[d]).join(", ");
  const hours = p.start === "00:00" && p.end === "24:00" ? "any time" : `${p.start}–${p.end}${p.end < p.start ? " (overnight)" : ""}`;
  return `${days}, ${hours}`;
}

/** A date-time as the site's local wall clock ("2026-12-27T09:00"), and back to an instant. */
export function toSiteInput(ms: number, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
export function siteInputToIso(value: string, timeZone: string): string | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value)) return null;
  const guess = Date.parse(`${value.slice(0, 16)}:00Z`);
  if (Number.isNaN(guess)) return null;
  let ms = guess;
  for (let i = 0; i < 3; i++) ms = guess - (Date.parse(`${toSiteInput(ms, timeZone)}:00Z`) - ms); // the zone's offset at that moment
  return new Date(ms).toISOString();
}
export const siteTime = (iso: string, timeZone: string): string => toSiteInput(Date.parse(iso), timeZone).replace("T", " ");

/** Identity notes of the given incidents, by incident ID, asked for again when an incident changed or a note arrived. */
export function useIdentities(items: Incident[]): Record<string, IncidentIdentity> {
  const { getToken } = useAuth();
  const { live } = useConsoleData();
  const [known, setKnown] = useState<Record<string, IncidentIdentity>>({});
  const asked = useRef(new Map<string, string>()); // incident -> version already asked for
  const [arrived, setArrived] = useState<Record<string, number>>({});

  useEffect(() => live?.onIdentity((m) => setArrived((a) => ({ ...a, [m.incident_id]: (a[m.incident_id] ?? 0) + 1 }))), [live]);

  const wanted = useMemo(() => items.slice(0, 100).map((i) => `${i.id}:${i.event_count}:${arrived[i.id] ?? 0}`).join(","), [items, arrived]);
  useEffect(() => {
    const todo = wanted.split(",").map((w) => [w.split(":", 1)[0], w]).filter(([id, version]) => id && asked.current.get(id) !== version);
    if (!todo.length) return;
    todo.forEach(([id, version]) => asked.current.set(id, version));
    void (async () => {
      try {
        const found = await listIdentities(await getToken(), todo.map(([id]) => id));
        setKnown((k) => ({ ...k, ...Object.fromEntries(found.map((f) => [f.incident_id, f])) }));
      } catch {
        todo.forEach(([id]) => asked.current.delete(id)); // the incident itself is shown either way; asked again on the next change
      }
    })();
  }, [wanted, getToken]);
  return known;
}

const REFUSALS: Record<string, string> = {
  face_matching_unavailable: "Face matching is not set up on this server yet. Ask your administrator.",
  too_many_people: "At most 50 people can be registered in this browser.",
  test_identities_only: "This server accepts only authorised test identities. Do not enrol real people here.",
  legacy_record: "This record is from the retired QR pilot. Register the person again if they agree to face matching.",
};
/** A failed Registered People request, in words for the operator. */
export function peopleError(e: unknown): string {
  const err = toApiError(e);
  return (err.code && REFUSALS[err.code]) || err.message;
}
