// Report files for the Reports page. They are made in the browser from the same saved incidents the API returns, so
// nothing is uploaded or stored. The file libraries load only when a report is created.

import { fetchEvidence, getPilot, listIdentities } from "../api";
import { SITE_NAME, cameraName, zoneName } from "../cameras";
import { eventLabel, snapshotUri } from "../incidents";
import { type Period, dateTimePKT, dayToInput, periodRange, periodText } from "../insights";
import { PERIOD_LIMIT, readPeriod } from "../useIncidentPeriod";
import type { Incident, IncidentStatus } from "@/types/incident";
import type { IdentityStatus } from "@/types/people";

export interface ReportChoices {
  format: "pdf" | "xlsx";
  period: Period;
  camera?: string;
  zone?: string;
  status?: IncidentStatus;
  snapshots: boolean;
  notes: boolean;
}

/** A snapshot, or why the report has none. */
export type Picture = Uint8Array | "none" | "missing" | "failed";

export interface Report {
  choices: ReportChoices;
  items: Incident[];
  /** Label and value lines that say what the report covers. */
  facts: [string, string][];
  /** Things a reader must know before relying on the report. */
  notices: string[];
  pictures: Map<string, Picture>;
  /** Registered People status by incident ID (never a name). null when it is not set up in this browser. */
  identities: Map<string, IdentityStatus> | null;
}

export const matchesReport = (i: Incident, c: Pick<ReportChoices, "camera" | "zone" | "status">) =>
  i.event_type === "restricted_zone_entry" && // the report is about zone entries
  (!c.camera || i.camera_id === c.camera) && (!c.zone || i.zone_id === c.zone) && (!c.status || i.status === c.status);

export const statusLabel = (s: IncidentStatus) => (s === "new" ? "New" : "Acknowledged");

const MAX_PICTURES = 100; // each one is a separate download, and a database read on the free plan
const PICTURES_AT_ONCE = 4;

async function loadPictures(items: Incident[], getToken: () => Promise<string>, onProgress: (text: string) => void): Promise<Map<string, Picture>> {
  const out = new Map<string, Picture>();
  const queue: { id: string; uri: string }[] = [];
  for (const i of items) {
    const uri = snapshotUri(i);
    if (uri) queue.push({ id: i.id, uri });
    else out.set(i.id, "none");
  }
  const total = queue.length;
  let done = 0;
  const work = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      let picture: Picture = "failed";
      for (let attempt = 0; attempt < 2 && picture === "failed"; attempt++) {
        try {
          const blob = await fetchEvidence(await getToken(), job.uri);
          picture = blob ? new Uint8Array(await blob.arrayBuffer()) : "missing";
        } catch {
          /* tried once more, then the report says so */
        }
      }
      out.set(job.id, picture);
      onProgress(`Adding snapshots, ${++done} of ${total}…`);
    }
  };
  await Promise.all(Array.from({ length: PICTURES_AT_ONCE }, work));
  return out;
}

/** Registered People statuses for the pilot zone's incidents; null when there is no pilot. */
async function loadIdentities(items: Incident[], getToken: () => Promise<string>): Promise<Map<string, IdentityStatus> | null> {
  const pilot = await getPilot(await getToken());
  if (!pilot) return null;
  const ids = items.filter((i) => i.camera_id === pilot.camera_id && i.zone_id === pilot.zone_id).map((i) => i.id);
  const out = new Map<string, IdentityStatus>();
  for (let n = 0; n < ids.length; n += 100) for (const f of await listIdentities(await getToken(), ids.slice(n, n + 100))) out.set(f.incident_id, f.status);
  return out;
}

/** Reads the incidents again (statuses as of now), builds the file and returns it. */
export async function createReport(
  choices: ReportChoices,
  by: { name: string },
  getToken: () => Promise<string>,
  onProgress: (text: string) => void,
): Promise<{ blob: Blob; name: string; count: number; notices: string[] }> {
  onProgress("Reading saved incidents…");
  const { from, to } = periodRange(choices.period);
  const { items: all, truncated } = await readPeriod(await getToken(), from, to);
  const createdAt = new Date();
  const items = all.filter((i) => matchesReport(i, choices));

  const notices: string[] = [];
  if (truncated) notices.push(`Incomplete: this period has more than ${PERIOD_LIMIT.toLocaleString("en-GB")} incidents and only the newest ${PERIOD_LIMIT.toLocaleString("en-GB")} were read. Choose a shorter period for a complete report.`);
  let pictures = new Map<string, Picture>();
  if (choices.format === "pdf" && choices.snapshots) {
    pictures = await loadPictures(items.slice(0, MAX_PICTURES), getToken, onProgress);
    if (items.length > MAX_PICTURES) notices.push(`Snapshots are included for the newest ${MAX_PICTURES} incidents only.`);
    const failed = [...pictures.values()].filter((p) => p === "failed").length;
    if (failed) notices.push(`${failed} ${failed === 1 ? "snapshot" : "snapshots"} couldn’t be downloaded. Create the report again to include ${failed === 1 ? "it" : "them"}.`);
  }

  let identities: Report["identities"] = null;
  if (choices.format === "xlsx") {
    try {
      identities = await loadIdentities(items, getToken);
      if (identities) notices.push("Permission check comes from printed QR cards, which can be lent or copied. It is not proof of who entered.");
    } catch {
      notices.push("The permission checks couldn’t be read, so that column is left out. Create the report again to include it.");
    }
  }

  const acknowledged = items.filter((i) => i.status === "acknowledged").length;
  const report: Report = {
    choices,
    items,
    facts: [
      ["Site", SITE_NAME],
      ["Period", periodText(choices.period)],
      ["Event", eventLabel("restricted_zone_entry")],
      ["Cameras", choices.camera ? cameraName(choices.camera) : "All cameras"],
      ["Zones", choices.zone ? zoneName(choices.zone) : "All zones"],
      ["Status", choices.status ? statusLabel(choices.status) : "All statuses"],
      ["Incidents", `${items.length} (${acknowledged} acknowledged, ${items.length - acknowledged} new)`],
      ["Created", `${dateTimePKT(createdAt.toISOString())} (UTC+05:00) by ${by.name}`],
    ],
    notices,
    pictures,
    identities,
  };

  onProgress("Creating the file…");
  const days = [dayToInput(choices.period.first), dayToInput(choices.period.last)];
  const name = `spectrix-incidents_${days[0] === days[1] ? days[0] : days.join("_to_")}.${choices.format}`;
  const blob = choices.format === "pdf" ? await (await import("./pdf")).pdfReport(report) : (await import("./sheet")).sheetReport(report);
  return { blob, name, count: items.length, notices };
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
