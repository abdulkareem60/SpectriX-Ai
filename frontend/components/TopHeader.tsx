"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, ChevronDown, LogOut, Settings2 } from "lucide-react";
import Logo from "./Logo";
import SystemStatus from "./SystemStatus";
import { useAuth } from "./AuthProvider";
import { useConsoleData } from "./console/ConsoleData";
import SosButton from "./response/SosButton";
import { SITE_NAME } from "@/lib/cameras";
import { dayPKT, useNow } from "@/lib/time";

const ROLES: Record<string, string> = { operator: "Security operator", supervisor: "Site supervisor", admin: "Administrator" };

export default function TopHeader() {
  const { state } = useAuth();
  const { newCount } = useConsoleData();
  const now = useNow();
  const hasNew = !!newCount && newCount !== "0";

  return (
    <header className="relative flex h-[100px] shrink-0 items-start gap-3 border-b border-ui-line bg-ui-side px-4 pt-3 md:col-span-2 md:h-[76px] md:items-center md:px-4 md:pt-0 xl:col-span-1 xl:col-start-2 xl:px-7">
      <Link href="/" className="flex h-11 items-center xl:hidden">
        <Logo className="text-[22px]" />
      </Link>
      <span className="absolute bottom-3 left-4 max-w-[55%] truncate text-xs text-ui-muted md:static md:ml-6 md:max-w-none md:text-sm md:font-medium md:text-ui-text xl:ml-0">{SITE_NAME}</span>
      <span className="mx-3 hidden h-7 w-px shrink-0 bg-ui-line md:block" />
      <span className="absolute bottom-3 right-4 flex md:static">
        <SystemStatus />
      </span>

      <div className="ml-auto flex shrink-0 items-center gap-1 md:gap-3 lg:gap-4">
        <span className="hidden text-xs font-medium uppercase text-ui-muted lg:block">{now ? dayPKT(now) : ""}</span>
        <SosButton />
        <Link
          href="/incidents"
          aria-label={hasNew ? `${newCount} new incidents` : "Incidents"}
          className="relative flex size-11 items-center justify-center rounded-md text-ui-muted transition-colors hover:bg-ui-control hover:text-ui-text"
        >
          <Bell size={20} strokeWidth={1.7} />
          {hasNew && <span className="absolute right-2.5 top-2 size-1.5 rounded-full bg-ui-accent" />}
        </Link>
        <span className="hidden h-7 w-px bg-ui-line md:block" />
        {state.status === "signed-in" ? (
          <AccountMenu name={state.user.displayName || state.email || "Signed in"} email={state.email} role={state.role} />
        ) : state.status === "signed-out" ? (
          <Link href="/login" className="flex h-11 items-center rounded-md bg-ui-solid px-4 text-xs font-semibold text-ui-on-solid transition-[filter] hover:brightness-110 md:h-9">
            Sign in
          </Link>
        ) : null}
      </div>
    </header>
  );
}

function AccountMenu({ name, email, role }: { name: string; email: string | null; role: string | null }) {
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
  const item = "flex h-11 w-full items-center gap-2.5 rounded-md px-3 text-[13px] font-medium transition-colors hover:bg-ui-control";

  return (
    <div ref={ref} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-label={`Account: ${name}`}
        onClick={() => setOpen((v) => !v)}
        className="flex h-11 items-center gap-3 rounded-md px-2 text-left transition-colors hover:bg-ui-control"
        data-testid="signed-in-user"
      >
        <span className="hidden lg:block">
          <span className="block max-w-44 truncate text-[13px] font-medium leading-4">{name}</span>
          <span className="mt-1 block text-xs leading-4 text-ui-muted">{(role && ROLES[role]) || "No role assigned"}</span>
        </span>
        <span className="flex size-7 items-center justify-center rounded-full bg-ui-active text-xs font-semibold uppercase text-ui-accent lg:hidden">{name[0]}</span>
        <ChevronDown size={18} strokeWidth={1.7} className="text-ui-muted max-lg:hidden" />
      </button>
      {open && (
        <div className="absolute right-0 top-12 z-30 w-60 rounded-lg border border-ui-line bg-ui-panel p-1.5 shadow-xl">
          <p className="truncate px-3 pt-2 text-xs font-medium">{email ?? name}</p>
          <p className="px-3 pb-2 pt-1 text-xs text-ui-muted">{(role && ROLES[role]) || "No role assigned"}</p>
          <Link href="/settings" onClick={() => setOpen(false)} className={item}>
            <Settings2 size={16} strokeWidth={1.7} /> Settings
          </Link>
          <button type="button" onClick={() => void handleLogout()} className={item}>
            <LogOut size={16} strokeWidth={1.7} /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
