import { PREVIEW_CAMERA_ID } from "./config";

/** Names shown to operators. Set per deployment; the camera's own ID is never shown as its name. */
export const SITE_NAME = (process.env.NEXT_PUBLIC_SITE_NAME ?? "").trim() || "Main site";
const CAMERA_NAME = (process.env.NEXT_PUBLIC_PREVIEW_CAMERA_NAME ?? "").trim() || "Main camera";
const CAMERA_AREA = (process.env.NEXT_PUBLIC_PREVIEW_CAMERA_AREA ?? "").trim() || "Operations";

export interface CameraInfo {
  id: string;
  code: string;
  name: string;
  area: string;
}

/** The one camera that is monitored: real video, real detections, real incidents. null when none is set. */
export const MONITORED_CAMERA: CameraInfo | null = PREVIEW_CAMERA_ID ? { id: PREVIEW_CAMERA_ID, code: "CAM 01", name: CAMERA_NAME, area: CAMERA_AREA } : null;

/**
 * Views that play prerecorded footage (public/footage, see CREDITS.md there). They are marked "Recorded", never
 * counted as live, and have no connection to the detection worker, so they can never raise an incident.
 */
export const RECORDED_CAMERAS: CameraInfo[] = [
  { id: "loading-dock", code: "CAM 02", name: "Loading dock", area: "Logistics" },
  { id: "east-corridor", code: "CAM 03", name: "East corridor", area: "Building A" },
  { id: "staff-parking", code: "CAM 04", name: "Staff parking", area: "Exterior" },
  { id: "main-lobby", code: "CAM 05", name: "Main lobby", area: "Building A" },
  { id: "south-entrance", code: "CAM 06", name: "South entrance", area: "Building B" },
];

/** "zone-a" → "Zone A", "cam_yard-2" → "Cam yard 2". */
function readable(id: string): string {
  const words = id.split(/[-_]+/).filter(Boolean);
  return words.map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w.length === 1 ? w.toUpperCase() : w)).join(" ") || id;
}

/** Names of the phone and laptop cameras (NEXT_PUBLIC_LIVE_CAMERAS, "id|Name|Area,…"), so incidents use the dashboard's names. */
const LIVE_NAMES: Record<string, string> = Object.fromEntries(
  (process.env.NEXT_PUBLIC_LIVE_CAMERAS ?? "")
    .split(",")
    .map((item) => item.split("|").map((s) => s.trim()))
    .filter(([id, name]) => id && name)
    .map(([id, name]) => [id, name]),
);

export const cameraName = (id: string): string => (id === MONITORED_CAMERA?.id ? MONITORED_CAMERA.name : (LIVE_NAMES[id] ?? readable(id)));
export const cameraCode = (id: string): string | null => (id === MONITORED_CAMERA?.id ? MONITORED_CAMERA.code : null);
/** Incidents carry the zone's ID only, which is made from the name it was first saved with. A possible weapon has no
 * zone: it can be anywhere in the picture. */
export const zoneName = (id: string | null | undefined): string => (id ? readable(id) : "Whole camera view");
