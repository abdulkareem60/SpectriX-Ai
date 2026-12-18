import { cameraCode, cameraName, zoneName } from "./cameras";
import type { EventType, Incident } from "@/types/incident";

const EVENT_LABEL: Record<EventType, string> = { restricted_zone_entry: "Restricted zone entry" };

export const EVENT_TYPES = Object.keys(EVENT_LABEL) as EventType[];

export const eventLabel = (type: EventType): string => EVENT_LABEL[type] ?? type;

/** Short form of "inc_" + 24 hex digits for reading aloud; the full ID stays available in the review dialog. */
export const shortId = (id: string): string => `INC–${id.replace(/^inc_/, "").slice(0, 6).toUpperCase()}`;

export const snapshotUri = (incident: Incident): string | null => incident.evidence.find((e) => e.kind === "snapshot")?.uri ?? null;

/** Case-insensitive match on the incident ID, camera, zone, event or note. */
export function matchesSearch(incident: Incident, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/-/g, "–");
  if (!q) return true;
  const text = [incident.id, shortId(incident.id), incident.camera_id, cameraName(incident.camera_id), cameraCode(incident.camera_id) ?? "", incident.zone_id, zoneName(incident.zone_id), eventLabel(incident.event_type), incident.acknowledgement_note ?? ""];
  return text.some((t) => t.toLowerCase().replace(/-/g, "–").includes(q));
}
