"use client";

import { useEffect, useState } from "react";
import type { LiveStream } from "./live";

const ACTIVE_MS = 9_000; // checked every second, so a stopped camera is reported within 10 s, when its picture turns "Stale"

export interface DetectionStatus {
  active: boolean;
  zones: { id: string; name: string }[];
  people: number;
  /** People inside a restricted zone. */
  inZone: number;
  /** Size of the frames the worker analyses, or null while nothing arrives. */
  frame: { width: number; height: number } | null;
}

const NONE: DetectionStatus = { active: false, zones: [], people: 0, inZone: 0, frame: null };

/** What the worker is reporting for one camera right now, from the live stream (not from the video). */
export function useDetectionStatus(live: LiveStream | null, cameraId: string): DetectionStatus {
  const [status, setStatus] = useState<DetectionStatus>(NONE);
  useEffect(() => {
    if (!live) return;
    let at = 0;
    let latest = NONE;
    const off = live.onDetections((d) => {
      if (d.camera_id !== cameraId) return;
      at = performance.now();
      latest = { active: true, zones: (d.zones ?? []).map((z) => ({ id: z.id, name: z.name })), people: d.people.length, inZone: d.people.filter((p) => p.in_zone).length, frame: { width: d.width, height: d.height } };
    });
    const timer = setInterval(() => setStatus(at && performance.now() - at < ACTIVE_MS ? latest : NONE), 1000);
    return () => {
      off();
      clearInterval(timer);
      setStatus(NONE);
    };
  }, [live, cameraId]);
  return status;
}
