import type { Zone } from "@/types/zone";
import type { Tone } from "@/components/live/StatusChip";

/** A camera's saved zones, as the API returned them for this browser's owner. */
export type SavedZones = { phase: "loading" } | { phase: "error" } | { phase: "ready"; zones: Zone[] };

export interface ZoneLine {
  tone: Tone;
  text: string;
  detail: string;
  /** "on": restricted-zone alerts are being checked for this camera right now. */
  on: boolean;
  action: "Draw a zone" | "Edit zone" | "Open zones" | null;
}

const names = (zones: Zone[]) => zones.map((z) => z.name).join(", ");

/**
 * What a camera's restricted-zone alerts are doing. `enforced`: the zone IDs the detector reports using for this
 * camera, or null while detection isn't running on it. `aspect`: width / height of the video shown, when known.
 * Saved zones alone never count as "on": only zones the detector reports.
 */
export function zoneLine(saved: SavedZones | undefined, enforced: string[] | null, aspect: number | null): ZoneLine {
  if (!saved || saved.phase === "loading") return { tone: "off", text: "Checking restricted zones…", detail: "", on: false, action: null };
  if (saved.phase === "error") return { tone: "warn", text: "Couldn’t check restricted zones", detail: "Zone alerts may be off.", on: false, action: "Open zones" };
  const enabled = saved.zones.filter((z) => z.enabled);
  if (!enabled.length)
    return saved.zones.length
      ? { tone: "warn", text: "Zone alerts are off", detail: "Its zone is saved with alerts turned off.", on: false, action: "Edit zone" }
      : { tone: "warn", text: "No restricted zone · no zone alerts", detail: "People are detected, but nobody is alerted for entering an area.", on: false, action: "Draw a zone" };
  const turned = aspect !== null && enabled.some((z) => Math.abs(z.reference_frame.width / z.reference_frame.height - aspect) / aspect > 0.05);
  const turnedNote = "It was drawn with the camera turned the other way, so it doesn’t line up. Hold the camera as before, or redraw the zone.";
  if (enforced === null)
    return { tone: turned ? "warn" : "off", text: `Zone saved · ${names(enabled)}`, detail: turned ? turnedNote : "Zone alerts start once detection is running.", on: false, action: "Edit zone" };
  if (enabled.every((z) => enforced.includes(z.zone_id)))
    return { tone: turned ? "warn" : "ok", text: `Zone alerts on · ${names(enabled)}`, detail: turned ? turnedNote : "", on: true, action: "Edit zone" };
  return { tone: "busy", text: "Zone saved · applying", detail: "Detection picks up a new or changed zone within about a minute.", on: false, action: "Edit zone" };
}
