// Contract types for Registered People. Source of truth: backend/app/schemas/people.py.

export type Role = "staff" | "contractor";
/** identified: a clear face match. uncertain: resembles someone, not clearly. unknown: a clear face of nobody registered.
 * no_evidence: no usable face of the person who entered. */
export type IdentityStatus = "identified" | "uncertain" | "unknown" | "no_evidence";
export type PermissionResult = "authorised" | "wrong_zone" | "outside_hours" | "not_started" | "expired" | "revoked" | "no_permission";
export type Verdict = "same_person" | "different_person" | "cannot_tell";

export interface Site {
  time_zone: string;
  updated_at: string | null;
  face_matching: boolean; // the server has the face models
  test_identities_only: boolean; // staging: only authorised test identities can be registered
}

export interface FaceTemplate {
  face_id: string;
  created_at: string;
  width_px: number;
  detector_score: number;
  model: string;
}

/** 0 = Monday. An end before the start runs past midnight. */
export interface PermissionInput {
  camera_id: string;
  zone_id: string;
  days: number[];
  start: string;
  end: string;
  valid_from: string;
  expires_at: string;
}

export interface Permission extends PermissionInput {
  permission_id: string;
  person_id: string;
  created_at: string;
  revoked_at: string | null;
  legacy: boolean; // from the retired QR pilot: every day, any time, between its dates
}

export interface Person {
  person_id: string;
  display_name: string | null; // null once deleted
  role: Role | null; // null: registered for the retired QR pilot
  status: "active" | "deleted";
  consent_notice_version: string;
  consent_given_at: string;
  created_at: string;
  deleted_at: string | null;
  faces: FaceTemplate[];
  legacy_card: boolean;
  face_consent: boolean; // false: agreed only to the retired QR pilot
  legacy: boolean; // a retired QR-pilot record: no name shown, can only be deleted
  test_identity: boolean;
  permissions: Permission[];
}

export interface AuditEntry {
  at: string;
  browser_id: string;
  action: string;
  target: string;
}

export interface IncidentIdentity {
  incident_id: string;
  status: IdentityStatus;
  reason: string;
  evidence: "face_match" | "legacy_qr";
  person_id: string | null;
  person_name: string | null;
  person_role: Role | null;
  person_test_identity: boolean;
  permission: PermissionResult | null;
  policy_exception: boolean;
  score: number | null;
  second_score: number | null;
  samples: number;
  face_px: number | null;
  entries: number;
  event_id: string | null;
  has_crop: boolean;
  review: { verdict: Verdict; reviewed_at: string; reviewed_by: string } | null;
  candidate: { person_id: string; display_name: string | null; score: number } | null;
}
