"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, ChevronDown, LogOut, Menu } from "lucide-react";
import ThemeToggle from "./ThemeToggle";
import BackendStatus from "./BackendStatus";
import { useAuth } from "./AuthProvider";
import { useConsoleData } from "./console/ConsoleData";
import { dayPKT, useNow } from "@/lib/time";

const TITLES: Record<string, string> = { "/dashboard": "Dashboard", "/incidents": "Incidents", "/zones": "Zones", "/settings": "Settings" };

export default function TopHeader({ onMenu }: { onMenu: () => void }) {
  const { state } = useAuth();
  const { newCount } = useConsoleData();
  const pathname = usePathname();
  const now = useNow();
  const hasNew = !!newCount && newCount !== "0";

  return (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-ui-line bg-ui-side px-4 sm:px-7 lg:h-[76px]">
      <button
        type="button"
        onClick={onMenu}
        aria-label="Open menu"
        className="-ml-2 flex size-11 items-center justify-center rounded-md text-ui-muted transition-colors hover:bg-ui-control hover:text-ui-text lg:hidden"
      >
        <Menu size={20} strokeWidth={1.7} />
      </button>
      <span className="hidden text-sm font-medium sm:block">{TITLES[pathname] ?? "Console"}</span>
      <span className="mx-3 hidden h-7 w-px bg-ui-line sm:block" />
      {/* API connectivity only. Camera status is not known to the backend yet. */}
      <BackendStatus />

      <div className="ml-auto flex items-center gap-1 sm:gap-3">
        <span className="hidden text-[11px] font-medium uppercase text-ui-muted md:block">{now ? dayPKT(now) : ""}</span>
        <ThemeToggle />
        <Link
          href="/incidents"
          aria-label={hasNew ? `${newCount} new incidents` : "Incidents"}
          className="relative flex size-11 items-center justify-center rounded-md text-ui-muted transition-colors hover:bg-ui-control hover:text-ui-text"
        >
          <Bell size={20} strokeWidth={1.7} />
          {hasNew && <span className="absolute right-2.5 top-2.5 size-1.5 rounded-full bg-ui-accent" />}
        </Link>
        <span className="hidden h-7 w-px bg-ui-line sm:block" />
        {state.status === "signed-in" ? (
          <AccountMenu email={state.email} role={state.role} />
        ) : state.status === "signed-out" ? (
          <Link href="/login" className="rounded-md bg-ui-solid px-3 py-2 text-xs font-semibold text-ui-on-solid transition-colors hover:brightness-110">
            Sign in
          </Link>
        ) : null}
      </div>
    </header>
  );
}

function AccountMenu({ email, role }: { email: string | null; role: string | null }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const { signOut } = useAuth();

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); // handled here: do not also leave the expanded camera
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const handleLogout = async () => {
    await signOut();
    router.push("/login");
  };

  return (
    <div ref={ref} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-label={`Account: ${email ?? "signed in"}`}
        onClick={() => setOpen((v) => !v)}
        className="flex h-11 items-center gap-3 rounded-md px-2 text-left transition-colors hover:bg-ui-control"
        data-testid="signed-in-user"
      >
        <span className="hidden sm:block">
          <span className="block max-w-44 truncate text-[13px] font-medium leading-4">{email ?? "Signed in"}</span>
          <span className="mt-1 block text-[11px] capitalize leading-[13px] text-ui-muted">{role ?? "no role"}</span>
        </span>
        <span className="flex size-7 items-center justify-center rounded-full bg-ui-active text-xs font-semibold uppercase text-ui-accent sm:hidden">{email?.[0] ?? "?"}</span>
        <ChevronDown size={16} strokeWidth={1.7} className="text-ui-muted" />
      </button>
      {open && (
        <div className="absolute right-0 top-12 z-30 w-60 rounded-lg border border-ui-line bg-ui-panel p-1.5 shadow-xl">
          <p className="truncate px-3 py-2 text-[11px] text-ui-muted">{email ?? "Signed in"}</p>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="flex h-10 w-full items-center gap-2.5 rounded-md px-3 text-[13px] font-medium transition-colors hover:bg-ui-control"
          >
            <LogOut size={16} strokeWidth={1.7} /> Logout
          </button>
        </div>
      )}
    </div>
  );
}
