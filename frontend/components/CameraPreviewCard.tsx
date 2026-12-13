"use client";

import { useEffect, useRef, useState } from "react";
import { Loader } from "lucide-react";
import { useAuth } from "./AuthProvider";
import CameraUnavailable from "./CameraUnavailable";
import FeedCard, { FeedMessage, type FeedState, type FeedViewProps } from "./console/FeedCard";
import { fetchCameraPreview } from "@/lib/api";
import { clockPKT, dayPKT } from "@/lib/time";

/** How often the tile asks the API for the latest frame. The worker sends about one per second. */
const POLL_MS = 1000;
/** A frame older than this (by the API's clock) is shown as stale: the worker or camera has stopped. */
export const STALE_AFTER_SECONDS = 10;

type View =
  | { phase: "loading" }
  | { phase: "waiting" }
  | { phase: "frame"; url: string; ageSeconds: number; capturedAt: string | null }
  | { phase: "error"; url: string | null };

function ageText(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  return `${Math.round(seconds / 3600)}h ago`;
}

/**
 * "Camera preview" tile: polls GET /v1/cameras/{id}/preview with the operator's ID token and shows the latest
 * JPEG the vision worker analysed. It is a periodically refreshed picture, not video. The browser never sees
 * the camera's address or the worker key.
 */
export default function CameraPreviewCard({ onState, onRetryLive, ...card }: FeedViewProps & { onRetryLive?: () => void }) {
  const cameraId = card.camera.id;
  const { state: auth, getToken } = useAuth();
  const [view, setView] = useState<View>({ phase: "loading" });
  const urlRef = useRef<string | null>(null);
  const signedIn = auth.status === "signed-in";

  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const replaceUrl = (next: string | null) => {
      if (urlRef.current && urlRef.current !== next) URL.revokeObjectURL(urlRef.current);
      urlRef.current = next;
    };

    const poll = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        try {
          const token = await getToken();
          const result = await fetchCameraPreview(token, cameraId, controller.signal);
          if (stopped) return;
          if (result.kind === "waiting") {
            replaceUrl(null);
            setView({ phase: "waiting" });
          } else {
            const url = URL.createObjectURL(result.image);
            setView({ phase: "frame", url, ageSeconds: result.ageSeconds, capturedAt: result.capturedAt });
            replaceUrl(url);
          }
        } catch (err) {
          if (stopped || (err instanceof DOMException && err.name === "AbortError")) return;
          setView({ phase: "error", url: urlRef.current }); // asked again at the next poll
        }
      }
      timer = setTimeout(poll, POLL_MS);
    };
    void poll();

    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      replaceUrl(null);
    };
  }, [signedIn, cameraId, getToken]);

  const shown: View = signedIn ? view : { phase: "loading" };
  const stale = shown.phase === "frame" && shown.ageSeconds > STALE_AFTER_SECONDS;
  const imageUrl = shown.phase === "frame" ? shown.url : shown.phase === "error" ? shown.url : null;

  const offline = shown.phase === "error" || shown.phase === "waiting";
  const feedState: FeedState = stale ? "stale" : shown.phase === "frame" ? "preview" : offline ? "offline" : "connecting";
  useEffect(() => {
    onState?.(feedState);
  }, [feedState, onState]);

  const badge = (
    {
      connecting: { text: "Connecting", tone: "muted" },
      preview: { text: `Preview · ${POLL_MS / 1000}s`, tone: "accent" },
      stale: { text: "Stale", tone: "warn" },
      offline: { text: "Offline", tone: "danger" },
    } as const
  )[feedState as "connecting" | "preview" | "stale" | "offline"];

  const meta =
    shown.phase === "frame"
      ? stale
        ? `Last frame ${clockPKT(shown.capturedAt)} · ${ageText(shown.ageSeconds)}`
        : `Updated ${ageText(shown.ageSeconds)}`
      : offline
        ? "No connection"
        : "Connecting…";

  return (
    <FeedCard
      {...card}
      badge={badge}
      meta={meta}
      aside={
        card.expanded &&
        onRetryLive && (
          <button type="button" onClick={onRetryLive} className="h-8 rounded bg-ui-control px-3 text-[11px] font-medium text-ui-text transition-colors hover:bg-ui-control-hover max-sm:h-11">
            Try live video
          </button>
        )
      }
      notice={imageUrl && (stale || offline) ? <span data-testid="camera-preview-warning">Image frozen · checking connection</span> : null}
      stamp={shown.phase === "frame" && shown.capturedAt ? `${dayPKT(shown.capturedAt).toUpperCase()}   ${clockPKT(shown.capturedAt)}  UTC+05:00` : null}
      testId="camera-preview"
      dataState={stale ? "stale" : shown.phase}
      badgeTestId="camera-preview-badge"
    >
      {imageUrl ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- object URL of an authenticated fetch; next/image cannot load it */}
          <img src={imageUrl} alt={`Latest picture from ${card.camera.name}`} className={`absolute inset-0 h-full w-full ${card.expanded ? "object-contain" : "object-cover"}`} />
          {(stale || offline) && <div className="absolute inset-0 bg-[#0b1017]/[0.32]" />}
        </>
      ) : offline ? (
        <CameraUnavailable />
      ) : (
        <FeedMessage icon={<Loader size={26} strokeWidth={1.4} className="animate-spin" />} title="Connecting to camera…" />
      )}
    </FeedCard>
  );
}
