// Contract types for the incident endpoints.
// Source of truth: backend/app/schemas/incidents.py and contracts/examples/incident.v1.json.
// Keep these in step with the backend: drift shows up as wrong labels, not as errors.

export type IncidentStatus = "new" | "acknowledged";
export type ReviewOutcome = "unreviewed" | "confirmed" | "false_alert" | "uncertain";
export type EvidenceKind = "snapshot" | "clip";
/** Workers send only the first; the others are made by the API. `drill` is a test of the whole chain, never a real event. */
export type EventType = "restricted_zone_entry" | "sos" | "monitoring_stopped" | "drill";

export type TimelineKind = "opened" | "notified" | "escalated" | "unanswered" | "acknowledged" | "resolved" | "cancelled" | "monitoring_restored" | "delivered";

export type CheckName = "camera" | "picture" | "detector" | "alert" | "phone" | "person";

/** One link of the chain, as a drill found it (docs/proof-drill.md). */
export interface DrillCheck {
  name: CheckName;
  state: "pending" | "passed" | "failed" | "skipped";
  ms: number | null;
  detail: string | null;
}

/** One step of the response. `devices`: the push service accepted the message; not proof that anyone saw it. */
export interface TimelineEntry {
  at: string;
  kind: TimelineKind;
  by: string | null;
  detail: string | null;
  devices: number | null;
  failed: number | null;
  /** "delivered" only: from sending until the device had shown it. */
  ms: number | null;
}

export interface IncidentLocation {
  latitude: number;
  longitude: number;
  accuracy_m: number;
  taken_at: string;
}

export interface Evidence {
  kind: EvidenceKind;
  uri: string; // storage reference, not a viewable URL
  captured_at?: string | null; // RFC 3339
}

export interface Incident {
  id: string;
  event_type: EventType;
  camera_id: string;
  zone_id: string;
  track_id: number;
  status: IncidentStatus;
  review_outcome: ReviewOutcome;
  detection_score: number;
  occurred_at: string; // RFC 3339 UTC
  last_event_at: string; // RFC 3339 UTC
  event_count: number;
  first_event_id: string; // UUID
  evidence: Evidence[];
  created_at: string; // RFC 3339 UTC
  updated_at: string; // RFC 3339 UTC
  acknowledged_at?: string | null;
  acknowledged_by?: string | null;
  acknowledgement_note?: string | null;
  /** When the next escalation is due; null once somebody answered. */
  escalate_at: string | null;
  escalation_level: number;
  acknowledged_by_label: string | null;
  acknowledged_by_browser: string | null;
  resolved_at: string | null;
  resolved_by_label: string | null;
  raised_by_label: string | null;
  raised_by_browser: string | null;
  message: string | null;
  location: IncidentLocation | null;
  timeline: TimelineEntry[];
  checks: DrillCheck[];
}

/** GET /v1/incidents response: newest first; pass next_cursor back as `cursor` for the next page. */
export interface IncidentList {
  items: Incident[];
  next_cursor: string | null;
}

/** Every API error uses this shape. */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
