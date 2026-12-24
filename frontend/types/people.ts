// Contract types for Registered People. Source of truth: backend/app/schemas/people.py.
import type { ZonePoint } from "./zone";

export type IdentityStatus = "valid_permission" | "invalid_permission" | "not_confirmed";
export type PermissionResult = "valid" | "none" | "not_started" | "expired" | "revoked";
export type Verdict = "same_person" | "different_person" | "cannot_tell";

/** The camera, zone and check-in spot of the pilot in this browser. */
export interface Pilot {
  camera_id: string;
  zone_id: string;
  spot: ZonePoint[];
  enabled: boolean;
  updated_at: string;
}

export interface Permission {
  permission_id: string;
  person_id: string;
  camera_id: string;
  zone_id: string;
  valid_from: string;
  valid_to: string;
  created_at: string;
  revoked_at: string | null;
}

export interface Person {
  person_id: string;
  display_name: string | null; // null once consent is withdrawn
  status: "active" | "withdrawn";
  consent_notice_version: string;
  consent_given_at: string;
  created_at: string;
  withdrawn_at: string | null;
  card_issued_at: string | null;
  permissions: Permission[];
}

/** Shown once. `code` is the text of the printed QR code. */
export interface Card {
  person_id: string;
  code: string;
  issued_at: string;
}

export interface IncidentIdentity {
  incident_id: string;
  status: IdentityStatus;
  reason: string;
  permission: PermissionResult | null;
  evidence: "printed_qr" | null;
  person_id: string | null;
  person_name: string | null;
  checked_in_at: string | null;
  entries: number;
  review: { verdict: Verdict; reviewed_at: string; reviewed_by: string } | null;
}
