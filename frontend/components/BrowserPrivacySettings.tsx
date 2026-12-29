"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { quietButton, solidButton } from "@/components/StatePanel";
import { ApiError, createDeviceLink } from "@/lib/api";
import { BrowserKeyError, linkThisBrowser, restoreWithRecoveryCode, thisBrowserId } from "@/lib/browserKey";

/** Settings card: whose monitoring this browser shows, restoring it with a recovery code, and forgetting it. */
export default function BrowserPrivacySettings() {
  const { state: auth, getToken, signOut } = useAuth();
  const router = useRouter();
  const [browserId, setBrowserId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmForget, setConfirmForget] = useState(false);
  const [linkCode, setLinkCode] = useState<{ code: string; until: string } | null>(null);
  const [joinCode, setJoinCode] = useState("");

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

  const makeLink = async () => {
    setBusy(true);
    setNote(null);
    try {
      const link = await createDeviceLink(await getToken());
      const until = new Date(link.expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      setLinkCode({ code: link.link_code, until });
    } catch (err) {
      setNote({ ok: false, text: err instanceof ApiError ? err.message : "A device code couldn’t be made. Try again in a moment." });
    } finally {
      setBusy(false);
    }
  };

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      await linkThisBrowser(getToken, joinCode);
      setJoinCode("");
      setBrowserId(await thisBrowserId());
      setNote({ ok: true, text: "Linked. This device now shares that device’s monitoring: its cameras, alerts and snapshots." });
    } catch (err) {
      setNote({ ok: false, text: err instanceof BrowserKeyError ? err.message : "This device couldn’t be linked. Try again in a moment." });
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
        Monitoring started here, with its alerts, snapshots and reports, is visible only in this browser profile. Others signed in with the
        same login on another browser don’t see it. Signing out keeps it here.
      </p>
      <p className="mt-3 text-xs">
        <span className="text-ui-muted">Browser ID </span>
        <span className="font-mono font-medium">{browserId ? `${browserId.slice(0, 8)}…` : "Setting up…"}</span>
      </p>

      <div className="mt-5">
        <p className="text-xs font-semibold">Use this monitoring on another device</p>
        <p className="mt-1 text-[11px] leading-4 text-ui-muted">
          For your own phone or tablet, for example to send its camera here. The device that enters the code sees this browser’s cameras,
          alerts and snapshots. Only give it to a device you use yourself.
        </p>
        {linkCode ? (
          <p className="mt-2 text-xs" role="status">
            <span className="font-mono text-base font-semibold tracking-wider">{linkCode.code}</span>
            <span className="ml-2 text-ui-muted">Works once, until {linkCode.until}.</span>
          </p>
        ) : (
          <button type="button" disabled={busy} onClick={() => void makeLink()} className={`${quietButton} mt-2`}>
            Make a device code
          </button>
        )}
      </div>

      <form onSubmit={(e) => void join(e)} className="mt-5">
        <label htmlFor="link-code" className="text-xs font-semibold">
          Join another device’s monitoring
        </label>
        <p className="mt-1 text-[11px] leading-4 text-ui-muted">Enter the code shown on your other device. Monitoring done here before stays with this browser’s own recovery code.</p>
        <div className="mt-2 flex gap-2">
          <input
            id="link-code"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
            placeholder="XXXXX-XXXXX"
            autoComplete="off"
            spellCheck={false}
            className="h-11 min-w-0 flex-1 rounded-md border border-ui-line bg-ui-panel px-3 font-mono text-xs"
          />
          <button type="submit" disabled={busy || joinCode.replace(/[^A-Z0-9]/g, "").length < 10} className={solidButton}>
            Join
          </button>
        </div>
      </form>

      <form onSubmit={(e) => void restore(e)} className="mt-5">
        <label htmlFor="recovery-code" className="text-xs font-semibold">
          Restore with a recovery code
        </label>
        <p className="mt-1 text-[11px] leading-4 text-ui-muted">Moves that monitoring data to this browser. Monitoring done here before stays with this browser’s own code.</p>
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
