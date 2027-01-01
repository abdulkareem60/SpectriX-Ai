"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CircleHelp, ShieldAlert, ShieldCheck } from "lucide-react";
import { useAuth } from "./AuthProvider";
import Logo from "./Logo";
import { NAV_GROUPS, type NavItem, SETTINGS, isActive } from "./navigation";
import { useConsoleData } from "./console/ConsoleData";
import { PREVIEW_CAMERA_ID } from "@/lib/config";
import { LIVE_ENABLED, useLiveMonitored } from "@/lib/liveStatus";
import { useDetectionStatus } from "@/lib/useDetectionStatus";

const row = "relative flex h-10 w-full items-center gap-3 rounded-lg text-[13px] transition-colors max-xl:justify-center xl:px-3";

/**
 * Main navigation: the full 200 px column on desktop, icons only on tablets. Phones use BottomNav.
 * Sized to fit a 640 px tall window without its own scrollbar; shorter windows scroll it with a thin bar.
 */
export default function Sidebar({ onHelp }: { onHelp: () => void }) {
  const pathname = usePathname();
  const { newCount } = useConsoleData();

  return (
    <aside aria-label="Navigation" className="hidden flex-col overflow-y-auto bg-ui-side px-3 pb-3 md:flex xl:col-start-1 xl:row-span-2 xl:row-start-1">
      <Link href="/" className="hidden h-[76px] shrink-0 items-center px-1.5 xl:flex">
        <Logo />
      </Link>

      <nav aria-label="Main" className="mt-4 xl:mt-2">
        {NAV_GROUPS.map((group, g) => (
          <div key={group.label} className={g ? "mt-3 border-t border-ui-line pt-3 xl:mt-4 xl:border-0 xl:pt-0" : ""}>
            <p className="mb-1.5 hidden px-3 text-[11px] font-semibold leading-[14px] text-ui-dim xl:block">{group.label}</p>
            <ul className="space-y-0.5">
              {group.items.map((item) => (
                <li key={item.href}>
                  <NavLink item={item} active={isActive(pathname, item.href)} count={item.href === "/incidents" && newCount && newCount !== "0" ? newCount : null} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="mt-auto space-y-0.5 border-t border-ui-line pt-3">
        <MonitoringStatus />
        <NavLink item={SETTINGS} active={isActive(pathname, SETTINGS.href)} />
        <button type="button" onClick={onHelp} title="Help & shortcuts" className={`${row} font-medium text-ui-muted hover:bg-ui-control hover:text-ui-text`}>
          <CircleHelp size={20} strokeWidth={1.7} className="shrink-0" />
          <span className="max-xl:sr-only">Help &amp; shortcuts</span>
        </button>
      </div>
    </aside>
  );
}

function NavLink({ item: { label, href, icon: Icon }, active, count = null }: { item: NavItem; active: boolean; count?: string | null }) {
  return (
    <Link
      href={href}
      title={label}
      aria-current={active ? "page" : undefined}
      className={`${row} ${active ? "bg-ui-active font-semibold text-ui-accent" : "font-medium text-ui-muted hover:bg-ui-control hover:text-ui-text"}`}
    >
      <Icon size={20} strokeWidth={1.7} className="shrink-0" />
      <span className="truncate max-xl:sr-only">{label}</span>
      {count && (
        <span className="rounded-[5px] bg-ui-danger-pill text-xs font-semibold text-ui-danger max-xl:absolute max-xl:right-0.5 max-xl:top-0 max-xl:px-1 max-xl:leading-4 xl:ml-auto xl:px-2 xl:py-0.5 xl:leading-4">
          {count}
          <span className="sr-only"> new</span>
        </span>
      )}
    </Link>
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
    <p className={`${row} font-medium max-xl:hidden`} role="status" data-testid="monitoring-status">
      <Icon size={20} strokeWidth={1.7} className={`shrink-0 ${active ? "text-ui-ok" : "text-ui-warn"}`} />
      <span className="truncate text-xs">{text}</span>
    </p>
  );
}
