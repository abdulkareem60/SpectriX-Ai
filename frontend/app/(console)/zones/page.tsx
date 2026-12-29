"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Loader, LogIn, TriangleAlert, VideoOff } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import StatePanel, { solidButton } from "@/components/StatePanel";
import ZoneEditor from "@/components/zones/ZoneEditor";
import ZoneList from "@/components/zones/ZoneList";
import { MONITORED_CAMERA } from "@/lib/cameras";
import { LIVE_CAMERAS } from "@/lib/liveControl";

// Shown as a hint only: the API decides (ZONE_EDITOR_ROLES, default supervisor and admin).
const EDITOR_ROLES = ["supervisor", "admin"];
const icon = { size: 32, strokeWidth: 1.4 };

export default function ZonesPage() {
  // useSearchParams needs a Suspense boundary in a prerendered page.
  return (
    <Suspense>
      <Zones />
    </Suspense>
  );
}

function Zones() {
  const { state: auth } = useAuth();
  const params = useSearchParams();

  if (auth.status !== "signed-in" || !MONITORED_CAMERA) {
    return (
      <div className="flex min-h-full items-center justify-center p-4">
        {auth.status === "loading" ? (
          <StatePanel icon={<Loader {...icon} className="animate-spin" />} as="h1" title="Loading zones…" />
        ) : auth.status === "config-error" ? (
          <StatePanel icon={<TriangleAlert {...icon} />} as="h1" title="Zones aren’t available" body="SpectriX Ai isn’t set up on this site yet. Contact your administrator." />
        ) : auth.status === "signed-out" ? (
          <StatePanel
            icon={<LogIn {...icon} />}
            as="h1"
            title="Sign in to view zones"
            body="Use your operator account to see the restricted areas of each camera."
            action={
              <Link href="/login" className={solidButton}>
                Sign in
              </Link>
            }
          />
        ) : (
          <StatePanel icon={<VideoOff {...icon} />} as="h1" title="No monitored camera" body="Ask your administrator to connect a camera. Its restricted zones will appear here." />
        )}
      </div>
    );
  }
  const canEdit = EDITOR_ROLES.includes(auth.role ?? "");
  // The monitored camera, or one of the phone and laptop cameras of live monitoring (their picture comes from the
  // GPU worker's preview while they are being monitored).
  const chosen = [MONITORED_CAMERA, ...LIVE_CAMERAS].find((c) => c.id === params.get("camera"));
  const monitoredId = MONITORED_CAMERA.id;
  const others = LIVE_CAMERAS.filter((c) => c.id !== monitoredId);
  return chosen ? (
    <ZoneEditor key={chosen.id} camera={chosen} canEdit={canEdit} />
  ) : (
    <>
      <ZoneList camera={MONITORED_CAMERA} canEdit={canEdit} role={auth.role} />
      {others.length > 0 && (
        <section className="px-4 pb-6 sm:px-7 sm:pb-7" aria-label="Phone and laptop cameras">
          <h2 className="text-[17px] font-semibold leading-[21px]">Phone and laptop cameras</h2>
          <p className="mt-1.5 text-xs text-ui-muted">Zones for cameras started from the dashboard or a linked phone. Start monitoring that camera first: the picture to draw on comes from it.</p>
          <ul className="mt-3 flex flex-wrap gap-2.5">
            {others.map((c) => (
              <li key={c.id}>
                <Link href={`/zones?camera=${c.id}`} className="flex h-11 items-center rounded-md bg-ui-control px-4 text-[13px] font-medium text-ui-text transition-colors hover:bg-ui-control-hover">
                  {c.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
