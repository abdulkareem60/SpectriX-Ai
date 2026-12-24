import { cameraName, zoneName } from "../cameras";
import { eventLabel, shortId, snapshotUri } from "../incidents";
import { IDENTITY_LABEL } from "../people";
import { type Report, statusLabel } from ".";
import { type Cell, xlsx } from "./xlsx";
import type { Incident } from "@/types/incident";

const when = (iso?: string | null) => (iso ? new Date(iso) : null);

const COLUMNS: { head: string; width: number; value: (i: Incident) => Cell; note?: true }[] = [
  { head: "Incident", width: 14, value: (i) => shortId(i.id) },
  { head: "Date and time (UTC+05:00)", width: 27, value: (i) => when(i.occurred_at) },
  { head: "Entries", width: 11, value: (i) => i.event_count },
  { head: "Last entry (UTC+05:00)", width: 27, value: (i) => when(i.last_event_at) },
  { head: "Event", width: 23, value: (i) => eventLabel(i.event_type) },
  { head: "Camera", width: 22, value: (i) => cameraName(i.camera_id) },
  { head: "Zone", width: 22, value: (i) => zoneName(i.zone_id) },
  { head: "Status", width: 15, value: (i) => statusLabel(i.status) },
  { head: "Acknowledged at (UTC+05:00)", width: 29, value: (i) => when(i.acknowledged_at) },
  { head: "Acknowledged by (user ID)", width: 32, value: (i) => i.acknowledged_by ?? null },
  { head: "Note", width: 50, value: (i) => i.acknowledgement_note ?? null, note: true },
  { head: "Detection score", width: 17, value: (i) => i.detection_score },
  { head: "Person number", width: 16, value: (i) => i.track_id },
  { head: "Snapshot", width: 11, value: (i) => (snapshotUri(i) ? "Yes" : "No") },
  { head: "Camera ID", width: 18, value: (i) => i.camera_id },
  { head: "Zone ID", width: 18, value: (i) => i.zone_id },
  { head: "Incident ID", width: 32, value: (i) => i.id },
];

export function sheetReport({ items, choices, facts, notices, identities }: Report): Blob {
  const columns = COLUMNS.filter((c) => choices.notes || !c.note);
  if (identities)
    columns.push({ head: "Permission check", width: 21, value: (i) => (identities.has(i.id) ? IDENTITY_LABEL[identities.get(i.id)!] : null) });
  const bytes = xlsx([
    { name: "Incidents", table: true, widths: columns.map((c) => c.width), rows: [columns.map((c) => c.head), ...items.map((i) => columns.map((c) => c.value(i)))] },
    { name: "About this report", widths: [16, 90], rows: [...facts, ["Read this", "Detections are possible incidents until an operator reviews them."], ...notices.map((n): Cell[] => ["Notice", n])] },
  ]);
  return new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
