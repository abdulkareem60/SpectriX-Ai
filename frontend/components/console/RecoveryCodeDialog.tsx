"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import Dialog from "./Dialog";
import { quietButton, solidButton } from "@/components/StatePanel";
import { confirmRecoveryCodeSaved, usePendingRecoveryCode } from "@/lib/browserKey";

/**
 * Shows this browser's recovery code once, when the browser is set up (or after a restore). Until the person confirms
 * they saved it, it shows again on the next visit. Only its hash is on the server, so it can't be shown again later.
 */
export default function RecoveryCodeDialog() {
  const code = usePendingRecoveryCode();
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const open = !!code && hiddenFor !== code;

  const copy = async () => {
    if (!code) return;
    await navigator.clipboard.writeText(code).then(() => setCopied(true)).catch(() => setCopied(false));
  };

  return (
    <Dialog open={open} onClose={() => setHiddenFor(code)} label="Save this browser’s recovery code" className="w-[420px] max-w-[calc(100vw-32px)]">
      <div className="p-5">
        <h2 className="text-[21px] font-semibold leading-[30px]">Save your recovery code</h2>
        <p className="mt-2 text-xs leading-5 text-ui-muted">
          Monitoring you start in this browser, with its alerts, snapshots and reports, is visible only in this browser, even to others
          using the same login. Signing out and back in here keeps it.
        </p>
        <p className="mt-2 text-xs leading-5 text-ui-muted">
          You need this code only if this browser’s data is cleared, or to see your monitoring on another browser. It is shown only now.
        </p>
        <p className="mt-4 select-all break-all rounded-md bg-ui-control px-3 py-3 text-center font-mono text-[15px] font-semibold tracking-wider" data-testid="recovery-code">
          {code}
        </p>
        <button type="button" onClick={() => void copy()} className={`${quietButton} mt-3 w-full`}>
          {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? "Copied" : "Copy code"}
        </button>
        <label className="mt-4 flex items-start gap-2.5 text-xs leading-5">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-1" data-autofocus />
          I saved this code somewhere safe, such as a password manager.
        </label>
        <button
          type="button"
          disabled={!saved}
          onClick={() => void confirmRecoveryCodeSaved().then(() => setSaved(false))}
          className={`${solidButton} mt-4 w-full`}
        >
          Done
        </button>
      </div>
    </Dialog>
  );
}
