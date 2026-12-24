"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CircleHelp, Monitor, ShieldAlert, ShieldCheck } from "lucide-react";
import { useAuth } from "./AuthProvider";
import Logo from "./Logo";
import { NAV_GROUPS, SETTINGS, isActive } from "./navigation";
import { useConsoleData } from "./console/ConsoleData";
import { SITE_NAME } from "@/lib/cameras";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { LIVE_ENABLED, useLiveMonitored } from "@/lib/liveStatus";
import { useDetectionStatus } from "@/lib/useDetectionStatus";

/** Main navigation: the full 200 px column on desktop, icons only on tablets. Phones use BottomNav. */
export default function Sidebar({ onHelp }: { onHelp: () => void }) {
  const pathname = usePathname();
  const { state: auth } = useAuth();
  const { newCount } = useConsoleData();

  return (
    <aside aria-label="Navigation" className="hidden flex-col overflow-y-auto bg-ui-side px-3 pb-4 md:flex xl:col-start-1 xl:row-span-2 xl:row-start-1">
      <Link href="/" className="hidden h-[76px] shrink-0 items-center px-1.5 xl:flex">
        <Logo />
      </Link>

      <nav aria-label="Main" className="mt-6 xl:mt-[18px]">
        {[...NAV_GROUPS, { label: "", items: [SETTINGS] }].map((group, g) => (
          <div key={group.label || "settings"} className={g ? "mt-4 border-t border-ui-line pt-4 xl:mt-[30px] xl:border-0 xl:pt-0" : ""}>
            {group.label && <p className="mb-2.5 hidden px-1 text-[11px] font-semibold leading-[14px] text-ui-dim xl:block">{group.label}</p>}
            <ul className="space-y-[6.5px]">
              {group.items.map(({ label, href, icon: Icon }) => {
                const active = isActive(pathname, href);
                const count = href === "/incidents" && newCount && newCount !== "0" ? newCount : null;
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      title={label}
                      aria-current={active ? "page" : undefined}
                      className={`relative flex h-11 items-center gap-3 rounded-lg text-[13px] transition-colors max-xl:justify-center xl:px-3 ${
                        active ? "bg-ui-active font-semibold text-ui-accent" : "font-medium text-ui-muted hover:bg-ui-control hover:text-ui-text"
                      }`}
                    >
                      <Icon size={20} strokeWidth={1.7} className="shrink-0" />
                      <span className="max-xl:sr-only">{label}</span>
                      {count && (
                        <span className="rounded-[5px] bg-ui-danger-pill text-xs font-semibold text-ui-danger max-xl:absolute max-xl:right-0.5 max-xl:top-0.5 max-xl:px-1 max-xl:leading-4 xl:ml-auto xl:px-2 xl:py-1 xl:leading-4">
                          {count}
                          <span className="sr-only"> new</span>
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="mt-auto pt-6">
        <MonitoringStatus />
        <button
          type="button"
          onClick={onHelp}
          title="Help & shortcuts"
          className="flex h-11 w-full items-center gap-3 rounded-lg text-xs text-ui-muted transition-colors hover:bg-ui-control hover:text-ui-text max-xl:justify-center xl:mt-5 xl:px-3"
        >
          <CircleHelp size={20} strokeWidth={1.7} /> <span className="max-xl:sr-only">Help &amp; shortcuts</span>
        </button>
        <p className="mx-1 mt-3 hidden items-center gap-2 border-t border-ui-line pl-2 pt-[18px] text-[11px] text-ui-dim xl:flex">
          <Monitor size={18} strokeWidth={1.7} />
          {auth.status === "signed-in" && auth.role ? `${auth.role[0].toUpperCase()}${auth.role.slice(1)} workspace` : "Operator workspace"}
        </p>
      </div>
    </aside>
  );
}

/** "Monitoring active" only while detections really arrive, from the camera's own worker or from the GPU worker. */
function MonitoringStatus() {
  const { state: auth } = useAuth();
  const { live, streamStatus } = useConsoleData();
  const detection = useDetectionStatus(live, PREVIEW_CAMERA_ID);
  const devices = useLiveMonitored();
  const active = detection.active || !!devices;
  const unknown = !active && LIVE_ENABLED && devices === null; // only the dashboard's live panel hears the GPU worker
  const text =
    auth.status === "loading" ? "Checking status…" : auth.status !== "signed-in" ? "Signed out" : streamStatus !== "open" ? "Reconnecting…" : active ? "Monitoring active" : unknown ? "Status on Dashboard" : "Monitoring inactive";
  const Icon = active ? ShieldCheck : ShieldAlert;
  return (
    <div className="mx-1 hidden rounded-lg bg-ui-panel p-3 xl:block" role="status" data-testid="monitoring-status">
      <p className="flex items-center gap-2 text-xs font-medium">
        <Icon size={18} strokeWidth={1.7} className={active ? "text-ui-ok" : "text-ui-warn"} />
        {text}
      </p>
      <p className="mt-2 truncate text-xs leading-4 text-ui-muted">{SITE_NAME}</p>
      <p className="mt-1.5 text-[11px] leading-[14px] text-ui-dim">All times UTC+05:00</p>
    </div>
  );
}
