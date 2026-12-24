"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useConsoleData } from "@/components/console/ConsoleData";
import type { Incident } from "@/types/incident";
import type { IdentityStatus, IncidentIdentity, PermissionResult, Pilot, Permission } from "@/types/people";
import { listIdentities, toApiError } from "./api";

export const NOTICE_VERSION = "2026-12-24"; // must match backend/app/schemas/people.py

export const IDENTITY_LABEL: Record<IdentityStatus, string> = {
  valid_permission: "Valid permission",
  invalid_permission: "No valid permission",
  not_confirmed: "Not confirmed",
};

export const PERMISSION_TEXT: Record<PermissionResult, string> = {
  valid: "They had permission for this zone at that time.",
  none: "They have no permission for this zone.",
  not_started: "Their permission had not started yet.",
  expired: "Their permission had expired.",
  revoked: "Their permission had been revoked.",
};

const REASON_TEXT: Record<string, string> = {
  no_check_in: "Nobody’s card was read for this person before they entered. They may be a registered person who did not check in, or someone else.",
  check_in_expired: "A card was read, but more than 30 seconds before the entry.",
  track_lost: "A card was read, but the camera lost sight of that person before the entry.",
  people_too_close: "A card was read, but someone else came too close to tell the two people apart.",
  card_seen_twice: "The same card was shown by more than one person, or one person showed two cards.",
  check_in_not_received: "The check-in did not reach the server.",
  check_in_mismatch: "The check-in belongs to another person on camera.",
  unknown_card: "The card shown is not valid here. It may be cancelled or replaced.",
  person_withdrawn: "The person withdrew their consent, so their name is no longer shown.",
  entry_not_checked: "No check-in result has arrived for this entry.",
  operator_rejected: "An operator reviewed the snapshot and did not confirm the person on the card.",
};
export const reasonText = (reason: string): string => REASON_TEXT[reason] ?? "The check-in could not be linked to the person who entered.";

export type PermissionState = "active" | "upcoming" | "expired" | "revoked";
export function permissionState(p: Permission, now: number): PermissionState {
  if (p.revoked_at) return "revoked";
  if (now < Date.parse(p.valid_from)) return "upcoming";
  return now < Date.parse(p.valid_to) ? "active" : "expired";
}

/** "2026-12-24T14:30" typed as Pakistan time, as RFC 3339; null when incomplete. */
export const pktInputToIso = (value: string): string | null => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value) ? `${value.slice(0, 16)}:00+05:00` : null);
export const isoToPktInput = (ms: number): string => new Date(ms + 5 * 3_600_000).toISOString().slice(0, 16);

export const inPilot = (i: Incident, pilot: Pilot | null): boolean => !!pilot && i.camera_id === pilot.camera_id && i.zone_id === pilot.zone_id;

/**
 * Identity status of the given incidents, by incident ID. Only incidents on the pilot's camera and zone are asked for,
 * and only again when an incident changed or the server says a check-in result arrived.
 */
export function useIdentities(items: Incident[]): Record<string, IncidentIdentity> {
  const { getToken } = useAuth();
  const { live, pilot } = useConsoleData();
  const [known, setKnown] = useState<Record<string, IncidentIdentity>>({});
  const asked = useRef(new Map<string, string>()); // incident -> version already asked for
  const [arrived, setArrived] = useState<Record<string, number>>({});

  useEffect(() => live?.onIdentity((m) => setArrived((a) => ({ ...a, [m.incident_id]: (a[m.incident_id] ?? 0) + 1 }))), [live]);

  const wanted = useMemo(
    () => items.filter((i) => inPilot(i, pilot)).slice(0, 100).map((i) => `${i.id}:${i.event_count}:${arrived[i.id] ?? 0}:${pilot?.updated_at}`).join(","),
    [items, pilot, arrived],
  );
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
  zone_not_found: "Save the restricted zone on this camera first.",
  spot_in_zone: "The check-in spot must be outside the restricted zone. Move it away from the zone’s edge.",
  person_withdrawn: "This person has withdrawn their consent.",
  too_many_people: "The pilot is limited to 50 people.",
  not_the_pilot_zone: "Permissions can be given only for the pilot’s zone.",
  permission_in_past: "The end time has already passed.",
  permission_too_long: "A permission can last at most 90 days.",
  nothing_to_review: "No check-in is linked to this incident.",
};
/** A failed Registered People request, in words for the operator. */
export function peopleError(e: unknown): string {
  const err = toApiError(e);
  return (err.code && REFUSALS[err.code]) || err.message;
}
