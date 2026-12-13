"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CircleHelp, Eye, Hexagon, LayoutGrid, Monitor, ShieldAlert, ShieldCheck, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { useConsoleData } from "./console/ConsoleData";
import { PREVIEW_CAMERA_ID } from "@/lib/config";

const navItems = [
  { label: "Dashboard", href: "/dashboard", icon: LayoutGrid },
  { label: "Incidents", href: "/incidents", icon: TriangleAlert },
  { label: "Zones", href: "/zones", icon: Hexagon },
  { label: "Settings", href: "/settings", icon: SlidersHorizontal },
];

/** Sidebar content. Shown in the fixed column on wide screens and in the menu drawer on smaller ones. */
export default function Sidebar({ onNavigate, onHelp }: { onNavigate?: () => void; onHelp: () => void }) {
  const pathname = usePathname();
  const { state: auth } = useAuth();
  const { newCount, streamStatus } = useConsoleData();
  const signedIn = auth.status === "signed-in";
  const connected = signedIn && streamStatus === "open";

  return (
    <div className="flex h-full min-h-[560px] flex-col bg-ui-side px-3 pb-5">
      <Link href="/" onClick={onNavigate} className="flex h-[76px] shrink-0 items-center gap-2.5 px-1.5">
        <span className="flex size-8 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/15">
          <Eye size={17} className="text-ui-accent" />
        </span>
        <span className="text-lg font-semibold tracking-tight">SpectriX Ai</span>
      </Link>

      <p className="mt-7 px-2.5 text-[10px] font-semibold text-ui-dim">WORKSPACE</p>
      <nav aria-label="Main" className="mt-3 space-y-[7px]">
        {navItems.map(({ label, href, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          const count = href === "/incidents" && newCount && newCount !== "0" ? newCount : null;
          return (
            <Link
              key={href}
              href={href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={`flex h-11 items-center gap-3 rounded-lg px-3 text-[13px] transition-colors ${
                active ? "bg-ui-active font-semibold text-ui-accent" : "font-medium text-ui-muted hover:bg-ui-control hover:text-ui-text"
              }`}
            >
              <Icon size={20} strokeWidth={1.7} className="shrink-0" />
              {label}
              {count && (
                <span className="ml-auto rounded-[5px] bg-ui-danger-bg px-2 py-1 text-[11px] font-semibold leading-[14px] text-ui-danger">
                  {count}
                  <span className="sr-only"> new</span>
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <div className="mt-auto pt-6">
        {/* Says only what is known: whether this page receives alerts. The API does not report worker health. */}
        <div className="mx-1 rounded-lg bg-ui-panel p-3 max-lg:bg-ui-control" role="status">
          <p className="flex items-center gap-2 text-xs font-medium">
            {connected ? <ShieldCheck size={18} strokeWidth={1.7} className="text-ui-ok" /> : <ShieldAlert size={18} strokeWidth={1.7} className="text-ui-warn" />}
            {connected ? "Live alerts on" : signedIn ? "Reconnecting…" : "Not signed in"}
          </p>
          <p className="mt-2 truncate text-[11px] text-ui-muted">{PREVIEW_CAMERA_ID || "No camera set"}</p>
          <p className="mt-1 text-[10px] text-ui-dim">All times UTC+05:00 (PKT)</p>
        </div>
        <button
          type="button"
          onClick={onHelp}
          className="mt-4 flex h-11 w-full items-center gap-3 rounded-lg px-3 text-xs text-ui-muted transition-colors hover:bg-ui-control hover:text-ui-text"
        >
          <CircleHelp size={20} strokeWidth={1.7} /> Help &amp; shortcuts
        </button>
        <p className="mx-1 mt-3 flex items-center gap-2 border-t border-ui-line pl-2 pt-4 text-[10px] text-ui-dim">
          <Monitor size={18} strokeWidth={1.7} />
          {signedIn && auth.role ? `${auth.role[0].toUpperCase()}${auth.role.slice(1)} workspace` : "Workspace"}
        </p>
      </div>
    </div>
  );
}
