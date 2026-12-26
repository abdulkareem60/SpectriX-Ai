"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import Dialog, { CloseButton } from "@/components/console/Dialog";
import { quietButton } from "@/components/StatePanel";
import { ApiError, createDeviceLink } from "@/lib/api";
import { qrPath } from "@/lib/qr";
import { clock } from "@/lib/station";
import StatusChip from "./StatusChip";

/** The link a phone opens: the code rides in the fragment, which browsers never send to a server. */
export const cameraLink = (code: string) => `${window.location.origin}/camera#${code.replace(/[^A-Z0-9]/gi, "")}`;

interface Props {
  open: boolean;
  onClose: () => void;
  /** The name of a camera that appeared since the dialog opened (a phone that connected), or null. */
  arrived: string | null;
}

/** "Add a phone camera": a one-time code (QR and typed), what it gives the phone, and whether the phone has connected. */
export default function AddPhoneDialog({ open, onClose, arrived }: Props) {
  const { getToken } = useAuth();
  const [code, setCode] = useState<{ code: string; until: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const make = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const link = await createDeviceLink(await getToken());
      setCode({ code: link.link_code, until: new Date(link.expires_at).getTime() });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "A code couldn’t be made. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }, [getToken]);

  useEffect(() => {
    if (!open) return;
    const first = setTimeout(() => void make(), 0);
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      setCode(null);
    };
  }, [open, make]);

  const expired = code !== null && now >= code.until;
  const qr = useMemo(() => (code && !expired ? qrPath(cameraLink(code.code)) : null), [code, expired]);
  const host = typeof window === "undefined" ? "" : window.location.host;

  return (
    <Dialog open={open} onClose={onClose} label="Add a phone camera" className="w-[440px]">
      <div className="relative p-5">
        <CloseButton onClick={onClose} />
        <h2 className="pr-14 text-[19px] font-semibold leading-7">Add a phone camera</h2>
        {arrived ? (
          <div className="mt-4" role="status">
            <StatusChip tone="ok">Phone connected as {arrived}</StatusChip>
            <p className="mt-2 text-[13px] leading-5 text-ui-muted">Its video now shows on this dashboard. You can close this.</p>
            <button type="button" data-autofocus onClick={onClose} className={`${quietButton} mt-4`}>
              Done
            </button>
          </div>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-5">
              <div className="grid size-[148px] flex-none place-items-center rounded-lg bg-white p-1" aria-hidden={!qr}>
                {qr ? (
                  <svg viewBox={`0 0 ${qr.size} ${qr.size}`} className="size-full" role="img" aria-label="QR code that opens the phone camera page with this code" shapeRendering="crispEdges">
                    <path d={qr.d} fill="#000" />
                  </svg>
                ) : (
                  <span className="px-3 text-center text-xs text-slate-500">{busy ? "Making a code…" : expired ? "Code expired" : ""}</span>
                )}
              </div>
              <div className="min-w-[180px] flex-1 text-[13px] leading-5">
                <p>Scan with the phone’s camera app.</p>
                <p className="mt-2 text-ui-muted">
                  Or open <span className="font-medium text-ui-text">{host}/camera</span> on the phone and enter:
                </p>
                <p className="mt-1 font-mono text-[22px] font-semibold tracking-[.08em]" data-testid="link-code">
                  {code && !expired ? code.code : "—"}
                </p>
              </div>
            </div>
            <p className="mt-4 text-[13px] leading-5 text-ui-muted">
              {code && !expired ? `Works once, until ${clock(code.until)}. ` : ""}
              The phone will see this browser’s cameras and alerts. Use only a phone you control.
            </p>
            {error && (
              <p className="mt-3 text-[13px] text-ui-danger-text" role="alert">
                {error}
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <span role="status">
                {expired ? (
                  <StatusChip tone="warn">This code has expired. Select New code to make another.</StatusChip>
                ) : code ? (
                  <StatusChip tone="busy">Waiting for the phone to start its camera…</StatusChip>
                ) : null}
              </span>
            </div>
            <div className="mt-4 flex flex-wrap gap-2.5">
              <button type="button" onClick={() => void make()} disabled={busy} className={quietButton} data-autofocus={expired || undefined}>
                New code
              </button>
              <button type="button" onClick={onClose} className={quietButton}>
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
