"use client";

import { useEffect, useState } from "react";
import { fetchEvidence } from "@/lib/api";
import { useAuth } from "./AuthProvider";

/**
 * The alert snapshot (the analysed frame that triggered the alert, zone and boxes drawn in). The worker sends the
 * alert first and uploads the snapshot right after, so a "not found" is retried for a few seconds.
 */
export default function EvidenceThumb({ uri, className = "" }: { uri: string; className?: string }) {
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

  if (url) {
    return (
      <a href={url} target="_blank" rel="noreferrer" title="Open the alert snapshot">
        {/* eslint-disable-next-line @next/next/no-img-element -- authenticated blob URL, not a static asset */}
        <img src={url} alt="Alert snapshot" className={`rounded border border-slate-200 dark:border-slate-700 object-cover ${className}`} data-testid="evidence-thumb" />
      </a>
    );
  }
  return (
    <div className={`rounded border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-[9px] text-slate-400 ${className}`}>
      {missing ? "No snapshot" : "Snapshot…"}
    </div>
  );
}
