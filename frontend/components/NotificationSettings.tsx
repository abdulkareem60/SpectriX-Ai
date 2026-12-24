"use client";

import { useEffect, useState } from "react";
import { useAuth } from "./AuthProvider";
import { quietButton } from "./StatePanel";
import Switch from "./Switch";
import { toApiError } from "@/lib/api";
import { type PushState, pushState, testPush, turnOffPush, turnOnPush } from "@/lib/push";

const HINTS: Record<PushState, string> = {
  on: "New incidents appear on this device, even when the dashboard is closed",
  off: "Get new incidents on this device, even when the dashboard is closed",
  blocked: "Blocked for this site. Allow notifications in the browser’s site settings, then reload this page",
  install: "On iPhone or iPad: tap Share, then Add to Home Screen, and open SpectriX Ai from there",
  unsupported: "This browser can’t show notifications. Try Chrome, Edge or Firefox",
  unavailable: "Notifications aren’t set up for this site yet",
};

/** The notification switch in Settings. It applies to this browser only. */
export default function NotificationSettings() {
  const { state: auth, getToken } = useAuth();
  const uid = auth.status === "signed-in" ? auth.user.uid : null;
  const [push, setPush] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!uid) return;
    let current = true;
    (async () => {
      try {
        const s = await pushState(await getToken());
        if (current) setPush(s);
      } catch (e) {
        if (current) setNote(toApiError(e).message);
      }
    })();
    return () => {
      current = false;
    };
  }, [uid, getToken]);

  if (!uid) return null;

  const run = async (work: () => Promise<void>, failed: string) => {
    setBusy(true);
    setNote("");
    try {
      await work();
    } catch (e) {
      console.error("Notifications:", e);
      setNote(failed);
    } finally {
      setBusy(false);
    }
  };
  const change = (on: boolean) =>
    run(async () => {
      if (on) return setPush(await turnOnPush(getToken, uid));
      setPush("off");
      await turnOffPush(await getToken());
    }, on ? "Notifications couldn’t be turned on. Try again in a moment." : "Notifications are off on this device.");
  const test = () =>
    run(async () => {
      await testPush(await getToken());
      setNote("Test sent. It should appear within a few seconds. If it doesn’t, check that your device allows notifications from this browser.");
    }, "The test couldn’t be sent. Turn notifications off and on, then try again.");

  return (
    <>
      <Switch
        label="Incident notifications"
        hint={push ? HINTS[push] : "Checking this device…"}
        on={push === "on"}
        onChange={(on) => void change(on)}
        disabled={busy || (push !== "on" && push !== "off")}
        testId="push-switch"
      />
      {push === "on" && (
        <button type="button" onClick={() => void test()} disabled={busy} className={`${quietButton} mt-3`} data-testid="push-test">
          Send a test
        </button>
      )}
      {note && (
        <p className="mt-3 text-xs leading-5 text-ui-muted" role="status" data-testid="push-note">
          {note}
        </p>
      )}
    </>
  );
}
