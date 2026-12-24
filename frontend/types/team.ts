// Contract types for the response team and monitoring health. Source of truth: backend/app/schemas/browsers.py and live.py.

/** responder: told about every alert at once. backup: only when nobody answered in time, and about every SOS. */
export type TeamRole = "responder" | "backup";

export interface TeamDevice {
  browser_id: string;
  created_at: string;
  label: string;
  role: TeamRole;
  this_device: boolean;
  notifications: boolean;
}

export interface Team {
  devices: TeamDevice[];
  escalation_seconds: number;
}

export interface WatchedCamera {
  camera_id: string;
  state: "active" | "stopped";
  last_seen_at: string;
  /** Frames arrive, but they show nothing useful. */
  problem: "frozen" | "dark" | "covered" | null;
  incident_id: string | null;
}
