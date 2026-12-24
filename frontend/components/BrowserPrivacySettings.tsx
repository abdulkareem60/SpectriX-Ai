"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { quietButton, solidButton } from "@/components/StatePanel";
import { BrowserKeyError, restoreWithRecoveryCode, thisBrowserId } from "@/lib/browserKey";

/** Settings card: whose monitoring this browser shows, restoring it with a recovery code, and forgetting it. */
export default function BrowserPrivacySettings() {
  const { state: auth, getToken, signOut } = useAuth();
  const router = useRouter();
  const [browserId, setBrowserId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmForget, setConfirmForget] = useState(false);

  useEffect(() => {
    void thisBrowserId().then(setBrowserId);
  }, [auth.status]);

  if (auth.status !== "signed-in") return null;

  const restore = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      await restoreWithRecoveryCode(getToken, code);
      setCode("");
      setBrowserId(await thisBrowserId());
      setNote({ ok: true, text: "Restored. Your monitoring data now shows in this browser. Save the new code shown." });
    } catch (err) {
      setNote({ ok: false, text: err instanceof BrowserKeyError ? err.message : "The data couldn’t be restored. Try again in a moment." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-xl border border-ui-line bg-ui-side p-5" aria-labelledby="browser-privacy">
      <h2 id="browser-privacy" className="text-[17px] font-semibold leading-[21px]">
        This browser
      </h2>
      <p className="mt-3 text-xs leading-5 text-ui-muted">
        Monitoring started here, with its alerts, snapshots and reports, is visible only in this browser profile and in the
        devices of its response team. Others signed in with the same login don’t see it. Signing out keeps it here.
      </p>
      <p className="mt-3 text-xs">
        <span className="text-ui-muted">Browser ID </span>
        <span className="font-mono font-medium">{browserId ? `${browserId.slice(0, 8)}…` : "Setting up…"}</span>
      </p>

      <form onSubmit={(e) => void restore(e)} className="mt-5">
        <label htmlFor="recovery-code" className="text-xs font-semibold">
          Restore with a recovery code
        </label>
        <p className="mt-1 text-[11px] leading-4 text-ui-muted">Moves that monitoring data to this browser and stops every other device of its team. Monitoring done here before stays with this browser’s own code.</p>
        <div className="mt-2 flex gap-2">
          <input
            id="recovery-code"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            className="h-11 min-w-0 flex-1 rounded-md border border-ui-line bg-ui-panel px-3 font-mono text-xs"
          />
          <button type="submit" disabled={busy || code.replace(/[^A-Z0-9]/g, "").length < 20} className={solidButton}>
            Restore
          </button>
        </div>
      </form>
      {note && (
        <p className={`mt-3 text-xs ${note.ok ? "text-ui-ok" : "text-ui-danger-text"}`} role={note.ok ? "status" : "alert"}>
          {note.text}
        </p>
      )}

      <div className="mt-6 border-t border-ui-line pt-4">
        {confirmForget ? (
          <>
            <p className="text-xs leading-5">
              This browser stops showing its monitoring data, here and after signing in again. It stays stored, and only the recovery code shows
              it again. Use this on a shared computer.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void signOut({ forgetBrowser: true }).then(() => router.push("/login"));
                }}
                className={`${quietButton} text-ui-danger-text`}
              >
                Sign out and forget this browser
              </button>
              <button type="button" onClick={() => setConfirmForget(false)} className={quietButton}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmForget(true)} className={quietButton}>
            Sign out and forget this browser…
          </button>
        )}
      </div>
    </section>
  );
}
