import { cameraCode, cameraName, zoneName } from "./cameras";
import type { EventType, Incident } from "@/types/incident";

const EVENT_LABEL: Record<EventType, string> = {
  restricted_zone_entry: "Restricted zone entry",
  sos: "SOS",
  monitoring_stopped: "Monitoring stopped",
  drill: "Drill (test)",
};

export const EVENT_TYPES = Object.keys(EVENT_LABEL) as EventType[];

export const eventLabel = (type: EventType): string => EVENT_LABEL[type] ?? type;

/** Short form of "inc_" + 24 hex digits for reading aloud; the full ID stays available in the review dialog. */
export const shortId = (id: string): string => `INC–${id.replace(/^inc_/, "").slice(0, 6).toUpperCase()}`;

/** The picture of the entry that raised the alert. */
export const snapshotUri = (incident: Incident): string | null => incident.evidence.find((e) => e.kind === "snapshot")?.uri ?? null;

/** Pictures of every entry in the incident, in the order the API received them. */
export const snapshots = (incident: Incident) => incident.evidence.filter((e) => e.kind === "snapshot");

/** "3 entries" when somebody entered the zone again soon after the alert; null for a single entry. */
export const entriesLabel = (incident: Incident): string | null => (incident.event_count > 1 ? `${incident.event_count} entries` : null);

/** Case-insensitive match on the incident ID, camera, zone, event or note. */
export function matchesSearch(incident: Incident, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/-/g, "–");
  if (!q) return true;
  const text = [incident.id, shortId(incident.id), incident.camera_id, cameraName(incident.camera_id), cameraCode(incident.camera_id) ?? "", incident.zone_id, zoneName(incident.zone_id), eventLabel(incident.event_type), incident.acknowledgement_note ?? "", incident.raised_by_label ?? "", incident.acknowledged_by_label ?? ""];
  return text.some((t) => t.toLowerCase().replace(/-/g, "–").includes(q));
}
