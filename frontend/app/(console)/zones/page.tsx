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
          <StatePanel icon={<Loader {...icon} className="animate-spin" />} title="Loading zones…" />
        ) : auth.status === "config-error" ? (
          <StatePanel icon={<TriangleAlert {...icon} />} title="Zones aren’t available" body="SpectriX Ai isn’t set up on this site yet. Contact your administrator." />
        ) : auth.status === "signed-out" ? (
          <StatePanel
            icon={<LogIn {...icon} />}
            title="Sign in to view zones"
            body="Use your operator account to see the restricted areas of each camera."
            action={
              <Link href="/login" className={solidButton}>
                Sign in
              </Link>
            }
          />
        ) : (
          <StatePanel icon={<VideoOff {...icon} />} title="No monitored camera" body="Ask your administrator to connect a camera. Its restricted zones will appear here." />
        )}
      </div>
    );
  }
  const canEdit = EDITOR_ROLES.includes(auth.role ?? "");
  return params.get("camera") === MONITORED_CAMERA.id ? (
    <ZoneEditor camera={MONITORED_CAMERA} canEdit={canEdit} />
  ) : (
    <ZoneList camera={MONITORED_CAMERA} canEdit={canEdit} role={auth.role} />
  );
}
