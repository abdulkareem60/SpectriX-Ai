// Contract types for zones. Source of truth: contracts/zone.v1.schema.json and backend/app/schemas/zones.py.

/** A corner as fractions of the full analysis frame: origin top-left, x to the right, y downwards. */
export interface ZonePoint {
  x: number;
  y: number;
}

export interface ReferenceFrame {
  width: number;
  height: number;
  captured_at: string; // RFC 3339 with offset
}

export interface Zone {
  schema_version: "1.0";
  camera_id: string;
  zone_id: string; // never changes once created
  name: string;
  kind: "restricted";
  enabled: boolean;
  version: number;
  points: ZonePoint[];
  reference_frame: ReferenceFrame;
}
