"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../AuthProvider";
import { ApiError, fetchCameraPreview } from "@/lib/api";

export interface Still {
  url: string;
  width: number;
  height: number;
  capturedAt: string;
  /** Age in seconds when it was loaded, by the API's clock. */
  ageSeconds: number;
}

export type StillState = { phase: "loading" } | { phase: "waiting" } | { phase: "error"; message: string } | { phase: "ready"; still: Still };

/** One still picture from the camera to draw on: the latest preview the worker sent. `refresh` loads a newer one. */
export function useCameraStill(cameraId: string) {
  const { state: auth, getToken } = useAuth();
  const signedIn = auth.status === "signed-in";
  const [state, setState] = useState<StillState>({ phase: "loading" });
  const url = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await fetchCameraPreview(await getToken(), cameraId);
      if (result.kind === "waiting") {
        setState({ phase: "waiting" });
        return;
      }
      const size = await createImageBitmap(result.image);
      const still: Still = {
        url: URL.createObjectURL(result.image),
        width: size.width,
        height: size.height,
        capturedAt: result.capturedAt ?? new Date(Date.now() - result.ageSeconds * 1000).toISOString(),
        ageSeconds: result.ageSeconds,
      };
      size.close();
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = still.url;
      setState({ phase: "ready", still });
    } catch (err) {
      setState({ phase: "error", message: err instanceof ApiError ? err.message : "The camera picture could not be read." });
    }
  }, [cameraId, getToken]);

  useEffect(() => {
    if (!signedIn || !cameraId) return;
    queueMicrotask(() => void refresh());
  }, [signedIn, cameraId, refresh]);
  useEffect(
    () => () => {
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  return { state, refresh };
}
