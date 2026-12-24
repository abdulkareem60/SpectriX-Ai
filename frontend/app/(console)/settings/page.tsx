"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { setTheme, useIsDark } from "@/components/ThemeToggle";
import PageHeader from "@/components/PageHeader";
import { quietButton, solidButton } from "@/components/StatePanel";
import BrowserPrivacySettings from "@/components/BrowserPrivacySettings";
import NotificationSettings from "@/components/NotificationSettings";
import TeamSettings from "@/components/response/TeamSettings";
import Switch from "@/components/Switch";
import { MONITORED_CAMERA, RECORDED_CAMERAS, SITE_NAME } from "@/lib/cameras";
import { setShortcutsEnabled, useShortcutsEnabled } from "@/lib/shortcuts";

const card = "rounded-xl border border-ui-line bg-ui-side p-5";
const list = "mt-5 grid grid-cols-[112px_minmax(0,1fr)] sm:grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-3.5 text-[13px]";
const link = "text-ui-accent underline underline-offset-2";

export default function SettingsPage() {
  const { state: auth, signOut } = useAuth();
  const router = useRouter();
  const dark = useIsDark();
  const shortcuts = useShortcutsEnabled();

  return (
    <div className="p-4 pb-6 sm:p-7">
      <PageHeader title="Settings" subtitle="Your workspace on this device." />

      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2 xl:max-w-[1040px]">
        <section className={card}>
          <h2 className="text-[17px] font-semibold leading-[21px]">Preferences</h2>
          <Switch label="Dark theme" hint="Recommended for control rooms" on={dark} onChange={setTheme} />
          <Switch label="Single-key shortcuts" hint="Search, filter and review incidents from the keyboard" on={shortcuts} onChange={setShortcutsEnabled} />
          <NotificationSettings />
        </section>

        <section className={card}>
          <h2 className="text-[17px] font-semibold leading-[21px]">Account</h2>
          {auth.status === "signed-in" ? (
            <>
              <dl className={list}>
                <dt className="text-ui-muted">Signed in as</dt>
                <dd className="break-words font-medium">{auth.email ?? auth.user.displayName ?? "—"}</dd>
                <dt className="text-ui-muted">Role</dt>
                <dd className="font-medium capitalize">{auth.role ?? "Not assigned"}</dd>
              </dl>
              <button type="button" onClick={() => void signOut().then(() => router.push("/login"))} className={`${quietButton} mt-6`}>
                Sign out
              </button>
            </>
          ) : (
            <>
              <p className="mt-4 text-[13px] leading-5 text-ui-muted">{auth.status === "loading" ? "Loading your account…" : "Sign in to monitor cameras and review incidents."}</p>
              {auth.status === "signed-out" && (
                <Link href="/login" className={`${solidButton} mt-5`}>
                  Sign in
                </Link>
              )}
            </>
          )}
        </section>

        <TeamSettings />

        <BrowserPrivacySettings />

        <section className={card}>
          <h2 className="text-[17px] font-semibold leading-[21px]">Site</h2>
          <dl className={list}>
            <dt className="text-ui-muted">Name</dt>
            <dd className="font-medium">{SITE_NAME}</dd>
            <dt className="text-ui-muted">Monitored camera</dt>
            <dd className="font-medium">{MONITORED_CAMERA ? `${MONITORED_CAMERA.name} · ${MONITORED_CAMERA.code}` : "None"}</dd>
            <dt className="text-ui-muted">Time zone</dt>
            <dd className="font-medium">UTC+05:00 (Pakistan)</dd>
          </dl>
        </section>

        <section className={card}>
          <h2 className="text-[17px] font-semibold leading-[21px]">Recorded footage</h2>
          <p className="mt-4 text-[13px] leading-5 text-ui-muted">
            {RECORDED_CAMERAS.map((c) => c.name).join(", ")} play saved footage. They aren’t live, aren’t monitored and never raise incidents.
          </p>
          <p className="mt-3 text-[13px] leading-5 text-ui-muted">
            Footage from the{" "}
            <a href="https://mevadata.org" target="_blank" rel="noreferrer" className={link}>
              MEVA dataset
            </a>{" "}
            by Kitware Inc. and IARPA, trimmed and resized, used under{" "}
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer" className={link}>
              CC BY 4.0
            </a>
            .
          </p>
        </section>
      </div>
    </div>
  );
}
