import { cameraCode, cameraName, zoneName } from "./cameras";
import type { EventType, Incident, WeaponClass } from "@/types/incident";

// "Possible": the detector can be wrong, and an operator checks every one.
const EVENT_LABEL: Record<EventType, string> = { restricted_zone_entry: "Restricted zone entry", weapon_detected: "Possible weapon" };
const WEAPON_LABEL: Record<WeaponClass, string> = { gun: "gun", knife: "knife" };

/** "Possible knife" for a weapon alert, else the event label. */
export const incidentTitle = (incident: Pick<Incident, "event_type" | "weapon_class">): string =>
  incident.event_type === "weapon_detected" && incident.weapon_class ? `Possible ${WEAPON_LABEL[incident.weapon_class] ?? incident.weapon_class}` : eventLabel(incident.event_type);

export const EVENT_TYPES = Object.keys(EVENT_LABEL) as EventType[];

export const eventLabel = (type: EventType): string => EVENT_LABEL[type] ?? type;

/** Short form of "inc_" + 24 hex digits for reading aloud; the full ID stays available in the review dialog. */
export const shortId = (id: string): string => `INC–${id.replace(/^inc_/, "").slice(0, 6).toUpperCase()}`;

/** The picture of the entry that raised the alert. */
export const snapshotUri = (incident: Incident): string | null => incident.evidence.find((e) => e.kind === "snapshot")?.uri ?? null;

/** Pictures of every entry in the incident, in the order the API received them. */
export const snapshots = (incident: Incident) => incident.evidence.filter((e) => e.kind === "snapshot");

/** "3 entries" when somebody entered the zone again soon after the alert; null for a single entry. */
export const entriesLabel = (incident: Incident): string | null =>
  incident.event_count > 1 ? (incident.event_type === "weapon_detected" ? `seen ${incident.event_count} times` : `${incident.event_count} entries`) : null;

/** Case-insensitive match on the incident ID, camera, zone, event or note. */
export function matchesSearch(incident: Incident, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/-/g, "–");
  if (!q) return true;
  const text = [incident.id, shortId(incident.id), incident.camera_id, cameraName(incident.camera_id), cameraCode(incident.camera_id) ?? "", incident.zone_id ?? "", zoneName(incident.zone_id), eventLabel(incident.event_type), incidentTitle(incident), incident.acknowledgement_note ?? ""];
  return text.some((t) => t.toLowerCase().replace(/-/g, "–").includes(q));
}

/** Shown under every possible-weapon check, from the measured evaluation (worker/README.md, weapon detection). */
export const WEAPON_LIMIT =
  "in testing it found about 7 in 10 guns but only 3 in 10 knives, sometimes called a knife a gun, and raised about one false alert every 30 seconds on ordinary scenes. Treat an alert as a lead to check, and do not rely on it to catch every weapon.";
export const WEAPON_REVIEW_NOTE = "Your answer is only recorded. It does not close the incident, and nothing happens automatically.";
