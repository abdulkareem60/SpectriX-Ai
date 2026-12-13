"use client";

import { useEffect, useState } from "react";
import { Loader } from "lucide-react";
import { fetchEvidence } from "@/lib/api";
import { useAuth } from "./AuthProvider";

/**
 * Loads an alert snapshot (the analysed frame that triggered the alert, zone and boxes drawn in). The worker sends
 * the alert first and uploads the snapshot right after, so a "not found" is retried for a few seconds.
 */
function useEvidence(uri: string): { url: string | null; missing: boolean } {
  const { getToken } = useAuth();
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let stopped = false;
    let objectUrl: string | null = null;
    (async () => {
      for (let attempt = 0; attempt < 8 && !stopped; attempt++) {
        try {
          const blob = await fetchEvidence(await getToken(), uri);
          if (blob) {
            if (stopped) return;
            objectUrl = URL.createObjectURL(blob);
            setUrl(objectUrl);
            return;
          }
        } catch {
          // network or server error: retry below
        }
        await new Promise((r) => setTimeout(r, 750 * (attempt + 1)));
      }
      if (!stopped) setMissing(true);
    })();
    return () => {
      stopped = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [uri, getToken]);

  return { url, missing };
}

export default function EvidenceThumb({ uri, className = "" }: { uri: string; className?: string }) {
  const { url, missing } = useEvidence(uri);
  if (url) {
    return (
      <a href={url} target="_blank" rel="noreferrer" title="Open the alert snapshot">
        {/* eslint-disable-next-line @next/next/no-img-element -- authenticated blob URL, not a static asset */}
        <img src={url} alt="Alert snapshot" className={`rounded object-cover ${className}`} data-testid="evidence-thumb" />
      </a>
    );
  }
  return (
    <div className={`flex items-center justify-center rounded bg-ui-control text-center text-[10px] leading-3 text-ui-muted ${className}`}>
      {missing ? "No snapshot" : "Snapshot…"}
    </div>
  );
}

/** Large snapshot for the incident review. Give it a `key` of the URI so a new incident starts clean. */
export function EvidenceImage({ uri }: { uri: string | null }) {
  return (
    <div className="relative flex aspect-[640/400] items-center justify-center overflow-hidden rounded-lg bg-ui-control">
      {uri ? <LoadedEvidence uri={uri} /> : <Unavailable body="This incident has no snapshot." />}
    </div>
  );
}

function LoadedEvidence({ uri }: { uri: string }) {
  const { url, missing } = useEvidence(uri);
  if (missing) return <Unavailable body="The snapshot could not be retrieved." />;
  if (!url) return <Loader size={24} strokeWidth={1.4} className="animate-spin text-ui-muted" aria-label="Loading snapshot" />;
  return (
    <a href={url} target="_blank" rel="noreferrer" title="Open the alert snapshot" className="absolute inset-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated blob URL, not a static asset */}
      <img src={url} alt="Captured snapshot of this incident" className="h-full w-full object-contain" data-testid="evidence-image" />
    </a>
  );
}

function Unavailable({ body }: { body: string }) {
  return (
    <div className="px-4 text-center">
      <p className="text-lg font-semibold sm:text-[21px]">Evidence unavailable</p>
      <p className="mt-2 text-xs leading-[22px] text-ui-muted">
        {body}
        <br />
        Event details are still available.
      </p>
    </div>
  );
}
