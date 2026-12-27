"use client";

import { useEffect, useState } from "react";
import { useAuth } from "../AuthProvider";

/** An image that needs this browser's sign-in (a face photo). Shown from memory; never cached by the browser. */
export default function PrivateImage({ load, alt, className = "" }: { load: (token: string, signal: AbortSignal) => Promise<Blob | null>; alt: string; className?: string }) {
  const { getToken } = useAuth();
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    const stop = new AbortController();
    let made: string | null = null;
    void (async () => {
      try {
        const blob = await load(await getToken(), stop.signal);
        if (stop.signal.aborted) return;
        if (!blob) return setMissing(true);
        made = URL.createObjectURL(blob);
        setUrl(made);
      } catch {
        if (!stop.signal.aborted) setMissing(true);
      }
    })();
    return () => {
      stop.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [load, getToken]);
  if (missing) return <span className={`flex items-center justify-center bg-ui-control text-center text-[11px] text-ui-muted ${className}`}>No image</span>;
  // eslint-disable-next-line @next/next/no-img-element -- a private blob: URL, not something next/image can optimise
  return url ? <img src={url} alt={alt} className={`object-cover ${className}`} /> : <span className={`block animate-pulse bg-ui-control ${className}`} aria-label="Loading image" />;
}
