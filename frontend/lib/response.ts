// The response loop as the screens show it (backend/app/services/response.py decides everything; nothing here does).

import type { CheckName, Incident, TimelineEntry } from "@/types/incident";
import { cameraName, zoneName } from "./cameras";

/** Only an alert that is still being escalated, or that nobody answered, interrupts the page. */
export function needsAnswer(i: Incident, now: number): boolean {
  if (i.status !== "new" || !i.timeline?.length || now - Date.parse(i.created_at) > 86_400_000) return false;
  if (i.event_type === "drill" && i.checks.some((c) => c.name === "detector" && c.state !== "passed")) return false; // nobody has been alerted yet
  return !!i.escalate_at || i.timeline.some((t) => t.kind === "unanswered");
}

const URGENCY = { sos: 0, monitoring_stopped: 1, restricted_zone_entry: 2, drill: 3 };

export const byUrgency = (a: Incident, b: Incident) => URGENCY[a.event_type] - URGENCY[b.event_type] || Date.parse(b.occurred_at) - Date.parse(a.occurred_at);

/** "Main camera · Zone A", or who pressed SOS. Never empty. */
export function whereText(i: Incident): string {
  const place = [i.camera_id && cameraName(i.camera_id), i.zone_id && zoneName(i.zone_id)].filter(Boolean).join(" · ");
  if (i.event_type !== "sos") return place || "Unknown place";
  return [`From ${i.raised_by_label ?? "a team device"}`, i.message, place && `near ${place}`].filter(Boolean).join(" · ");
}

export const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export const CHECKS: Record<CheckName, string> = {
  camera: "Camera sends pictures",
  picture: "Picture shows the scene",
  detector: "Detector finds a person in the zone",
  alert: "Alert is stored and sent",
  phone: "A phone shows it",
  person: "Somebody answers",
};

export const PROOF_HOURS = 24;

const RECEIPT_MS = 10_000;

/** Somebody can answer in the app before their phone has reported that it showed the notification. The API corrects the
 *  result when the report arrives, so for a few seconds the phone is still "waiting", not "failed". */
export function awaitingReceipt(i: Incident, now: number): Incident {
  const early = !!i.resolved_at && Math.abs(now - Date.parse(i.resolved_at)) < RECEIPT_MS && i.checks.some((c) => c.name === "person" && c.state === "passed");
  if (!early || !i.checks.some((c) => c.name === "phone" && c.state === "failed")) return i;
  return { ...i, resolved_at: null, checks: i.checks.map((c) => (c.name === "phone" ? { ...c, state: "pending", detail: null } : c)) };
}

export type Verdict = "running" | "proven" | "old" | "broken";
export function drillVerdict(i: Incident, now: number): Verdict {
  if (!i.resolved_at) return "running";
  if (i.checks.some((c) => c.state !== "passed")) return "broken";
  return now - Date.parse(i.resolved_at) > PROOF_HOURS * 3_600_000 ? "old" : "proven";
}

const devices = (n: number) => `${n} ${n === 1 ? "device" : "devices"}`;

export function timelineText(t: TimelineEntry): string {
  switch (t.kind) {
    case "opened":
      return t.by ? `SOS pressed on ${t.by}` : "Alert stored";
    case "notified": {
      const who = t.detail === "responders" ? "responder " : "";
      if (!t.devices) return `No ${who}device could be notified${t.failed ? ` (${t.failed} failed)` : ""}`;
      return `Notification sent to ${who}${devices(t.devices)}${t.failed ? `, ${t.failed} failed` : ""}`;
    }
    case "escalated":
      return "No answer in time. Escalated to every device";
    case "unanswered":
      return "Nobody answered. No more reminders";
    case "acknowledged":
      return `${t.by ?? "Someone"} is responding`;
    case "resolved":
      return `Closed by ${t.by ?? "someone"}`;
    case "cancelled":
      return `Cancelled by ${t.by ?? "the sender"}`;
    case "delivered":
      return `Shown on ${t.by ?? "a device"}${t.ms === null ? "" : ` after ${seconds(t.ms)}`}`;
    case "monitoring_restored":
      return "The camera is being watched again";
  }
}

/** Devices that the last round of notifications was accepted for; null before any round (or with notifications off). */
export const lastReach = (i: Incident): number | null => i.timeline?.findLast((t) => t.kind === "notified")?.devices ?? null;

export const mapLink = (l: { latitude: number; longitude: number }) => `https://www.google.com/maps/search/?api=1&query=${l.latitude},${l.longitude}`;
