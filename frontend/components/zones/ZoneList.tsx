"use client";

import Link from "next/link";
import { VideoOff } from "lucide-react";
import StatePanel, { quietButton } from "../StatePanel";
import { useCameraStill } from "./useCameraStill";
import { useZones } from "./useZones";
import { type CameraInfo, RECORDED_CAMERAS } from "@/lib/cameras";

const OLD_SECONDS = 10;

/** Every camera with its zones. Only the monitored camera can have zones: recorded footage is never analysed. */
export default function ZoneList({ camera, canEdit, role }: { camera: CameraInfo; canEdit: boolean; role: string | null }) {
  const { state: zones, reload } = useZones(camera.id);
  const { state: still } = useCameraStill(camera.id);
  const list = zones.phase === "ready" ? zones.zones : [];
  const active = list.filter((z) => z.enabled);
  const offline = still.phase === "waiting" || still.phase === "error";
  const badge =
    still.phase === "ready"
      ? still.still.ageSeconds > OLD_SECONDS
        ? { text: "Stale", tone: "text-ui-warn" }
        : { text: "Preview", tone: "text-ui-accent" }
      : offline
        ? { text: "Offline", tone: "text-ui-danger" }
        : { text: "Connecting", tone: "text-ui-muted" };

  return (
    <div className="p-4 pb-6 sm:p-7">
      <p className="text-xs text-ui-muted max-sm:hidden">Workspace / Zones</p>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-4 sm:mt-3">
        <div>
          <h1 className="text-[26px] font-semibold leading-[34px] sm:text-[28px]">Zones</h1>
          <p className="mt-[9px] text-[13px] leading-5 text-ui-muted">Choose a camera to inspect or manage its restricted boundaries.</p>
        </div>
        <p className="flex h-9 items-center rounded-md bg-ui-active px-4 text-xs font-medium text-ui-accent">
          <span className="capitalize">{role ?? "No role"}</span>&nbsp;· {canEdit ? "Edit access" : "View only"}
        </p>
      </div>

      <div className="mt-6 flex min-h-[62px] flex-wrap items-center gap-x-16 gap-y-2 rounded-lg bg-ui-panel px-5 py-3 text-xs text-ui-muted">
        <span className="text-sm font-semibold text-ui-text">{RECORDED_CAMERAS.length + 1} cameras</span>
        <span role="status">
          {zones.phase === "ready" ? `${active.length} active ${active.length === 1 ? "zone" : "zones"}` : zones.phase === "loading" ? "Loading zones…" : "Zones unavailable"}
        </span>
        <span>{offline ? "1 camera offline · Saved boundaries are protected" : "Saved boundaries are protected"}</span>
      </div>

      {zones.phase === "error" ? (
        <div className="mt-5 rounded-[10px] border border-ui-line bg-ui-panel">
          <StatePanel
            compact
            icon={<VideoOff size={22} strokeWidth={1.4} />}
            title="Zones couldn’t load"
            body={zones.message}
            action={
              <button type="button" onClick={() => void reload()} className={quietButton}>
                Try again
              </button>
            }
          />
        </div>
      ) : null}

      <ul className="mt-5 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        <Card
          camera={camera}
          badge={badge}
          image={still.phase === "ready" ? still.still.url : null}
          zone={zones.phase !== "ready" ? "—" : list.length ? list.map((z) => (z.enabled ? z.name : `${z.name} (off)`)).join(", ") : "No zone"}
          href={`/zones?camera=${camera.id}`}
          action={canEdit ? "Manage zone" : "View zone"}
        />
        {RECORDED_CAMERAS.map((c) => (
          <Card
            key={c.id}
            camera={c}
            badge={{ text: "Recorded", tone: "text-ui-muted" }}
            image={`/footage/${c.id}.jpg`}
            zone="Not monitored"
            href={`/dashboard?camera=${c.id}`}
            action="View footage"
          />
        ))}
      </ul>
      <p className="mt-6 text-xs leading-5 text-ui-muted">Zones are editable by supervisors and admins. Operators can view saved boundaries from their camera feed.</p>
    </div>
  );
}

interface CardProps {
  camera: CameraInfo;
  badge: { text: string; tone: string };
  image: string | null;
  zone: string;
  href: string;
  action: string;
}

function Card({ camera, badge, image, zone, href, action }: CardProps) {
  return (
    <li className="flex flex-col overflow-hidden rounded-[10px] border border-ui-line bg-ui-panel" data-testid="zone-camera" data-camera={camera.id}>
      <div className="dark relative aspect-[430/195] bg-[#1b2a38]">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element -- object URL of an authenticated fetch, or a small local poster
          <img src={image} alt="" loading="lazy" className={`absolute inset-0 h-full w-full object-cover ${badge.text === "Recorded" ? "brightness-[.92] saturate-[.8]" : ""}`} />
        ) : (
          <p className="absolute inset-0 flex items-center justify-center text-xs text-ui-muted">{badge.text === "Connecting" ? "Loading image…" : "No image available"}</p>
        )}
        <span className={`absolute left-3 top-3 flex h-6 min-w-[70px] items-center rounded bg-[#0b131d] px-[9px] text-[10px] font-semibold uppercase ${badge.tone}`}>{badge.text}</span>
      </div>
      <div className="flex flex-1 items-end justify-between gap-3 p-4">
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-semibold leading-[18px]">{camera.name}</h2>
          <p className="mt-2 text-[11px] leading-[13px] text-ui-muted">
            {camera.code} · {camera.area}
          </p>
          <p className={`mt-3 truncate text-xs leading-4 ${zone === "Not monitored" || zone === "No zone" ? "text-ui-muted" : "text-ui-accent"}`}>{zone}</p>
        </div>
        <Link href={href} aria-label={`${action}, ${camera.name}`} className={`${quietButton} min-w-[118px] shrink-0 text-xs!`}>
          {action}
        </Link>
      </div>
    </li>
  );
}
