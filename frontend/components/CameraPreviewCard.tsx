"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, Loader, LogIn, VideoOff } from "lucide-react";
import { useAuth } from "./AuthProvider";
import FeedCard, { FeedMessage, type FeedState, type FeedViewProps } from "./console/FeedCard";
import { ApiError, fetchCameraPreview } from "@/lib/api";
import { clockPKT, dayPKT } from "@/lib/time";

/** How often the tile asks the API for the latest frame. The worker sends about one per second. */
const POLL_MS = 1000;
/** A frame older than this (by the API's clock) is shown as stale: the worker or camera has stopped. */
export const STALE_AFTER_SECONDS = 10;

type View =
  | { phase: "loading" }
  | { phase: "waiting" }
  | { phase: "frame"; url: string; ageSeconds: number; capturedAt: string | null }
  | { phase: "error"; error: ApiError; url: string | null };

function ageText(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

/**
 * "Camera preview" tile: polls GET /v1/cameras/{id}/preview with the operator's ID token and shows the latest
 * JPEG the vision worker analysed. It is a periodically refreshed picture, not video. The browser never sees
 * the camera's address or the worker key.
 */
export default function CameraPreviewCard({ cameraId, onState, ...card }: { cameraId: string } & FeedViewProps) {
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
          const error = err instanceof ApiError ? err : new ApiError("server", err instanceof Error ? err.message : "Unknown error.");
          setView({ phase: "error", error, url: urlRef.current });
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

  const feedState: FeedState = stale ? "stale" : shown.phase === "frame" ? "preview" : shown.phase === "error" ? "offline" : shown.phase === "waiting" ? "waiting" : "connecting";
  useEffect(() => {
    onState?.(feedState);
  }, [feedState, onState]);

  const badge = {
    connecting: { text: "Loading", tone: "muted" },
    waiting: { text: "Waiting", tone: "muted" },
    preview: { text: `Preview · ${POLL_MS / 1000}s`, tone: "accent" },
    stale: { text: "Stale", tone: "warn" },
    offline: { text: "Offline", tone: "danger" },
  }[feedState as Exclude<FeedState, "live" | "sample">] as { text: string; tone: "muted" | "accent" | "warn" | "danger" };

  const meta =
    shown.phase === "frame"
      ? `${stale ? "Last frame" : "Frame from"} ${clockPKT(shown.capturedAt)} PKT · ${ageText(shown.ageSeconds)}`
      : shown.phase === "error"
        ? "Preview unavailable"
        : "Refreshes about every second";
  const notice =
    !imageUrl ? null : shown.phase === "error" ? `Preview unavailable: ${shown.error.message}` : stale ? "Image frozen. Is the worker running?" : null;

  return (
    <FeedCard
      {...card}
      name={cameraId}
      badge={badge}
      meta={meta}
      metaTone={badge.tone}
      notice={notice && <span data-testid="camera-preview-warning">{notice}</span>}
      stamp={shown.phase === "frame" && shown.capturedAt ? `${dayPKT(shown.capturedAt).toUpperCase()}  ${clockPKT(shown.capturedAt)}  UTC+05:00` : null}
      testId="camera-preview"
      dataState={stale ? "stale" : shown.phase}
      badgeTestId="camera-preview-badge"
      nameTestId="camera-preview-id"
    >
      {imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- object URL of an authenticated fetch; next/image cannot load it
        <img
          src={imageUrl}
          alt={`Camera preview for ${cameraId}`}
          className={`absolute inset-0 h-full w-full object-contain ${stale || shown.phase === "error" ? "opacity-60 grayscale" : ""}`}
        />
      ) : !signedIn ? (
        <FeedMessage icon={<LogIn size={26} strokeWidth={1.4} />} title="Sign in to see the camera preview" />
      ) : shown.phase === "waiting" ? (
        <FeedMessage
          icon={<VideoOff size={30} strokeWidth={1.4} />}
          title="Waiting for the first frame"
          body={`Start the vision worker for ${cameraId} with [preview] enabled = true`}
        />
      ) : shown.phase === "error" ? (
        <FeedMessage icon={<AlertCircle size={26} strokeWidth={1.4} />} title="Camera unavailable" body={shown.error.message} />
      ) : (
        <FeedMessage icon={<Loader size={24} strokeWidth={1.4} className="animate-spin" />} title="Loading camera preview…" />
      )}
    </FeedCard>
  );
}
