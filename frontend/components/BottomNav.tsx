"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, CircleHelp, Ellipsis, X } from "lucide-react";
import { DASHBOARD, INCIDENTS, MORE_ITEMS, type NavItem, ZONES, isActive } from "./navigation";
import { useConsoleData } from "./console/ConsoleData";

const item = "relative flex h-14 flex-1 flex-col items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors";

/** Phone navigation: three main pages, and "More" for the rest. */
export default function BottomNav({ onHelp }: { onHelp: () => void }) {
  const pathname = usePathname();
  const { newCount } = useConsoleData();
  const [open, setOpen] = useState(false);
  const more = MORE_ITEMS;
  const inMore = more.some((m) => isActive(pathname, m.href));

  return (
    <nav aria-label="Main" className="flex shrink-0 gap-1 border-t border-ui-line bg-ui-side px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2.5 md:hidden">
      {[DASHBOARD, INCIDENTS, ZONES].map(({ label, href, icon: Icon }) => {
        const active = isActive(pathname, href);
        return (
          <Link key={href} href={href} aria-current={active ? "page" : undefined} className={`${item} ${active ? "bg-ui-active text-ui-accent" : "text-ui-muted hover:text-ui-text"}`}>
            <Icon size={20} strokeWidth={1.7} />
            {label}
            {href === "/incidents" && newCount && newCount !== "0" && (
              <span className="absolute left-1/2 top-0.5 ml-2 rounded-[5px] bg-ui-danger-pill px-1 text-[11px] font-semibold leading-4 text-ui-danger">
                {newCount}
                <span className="sr-only"> new</span>
              </span>
            )}
          </Link>
        );
      })}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-current={inMore ? "page" : undefined}
        onClick={() => setOpen(true)}
        className={`${item} ${inMore ? "bg-ui-active text-ui-accent" : "text-ui-muted hover:text-ui-text"}`}
      >
        <Ellipsis size={20} strokeWidth={1.7} /> More
      </button>
      <MoreSheet
        open={open}
        onClose={() => setOpen(false)}
        pathname={pathname}
        items={more}
        onHelp={() => {
          setOpen(false);
          onHelp();
        }}
      />
    </nav>
  );
}

const row = "flex h-[52px] w-full items-center gap-3.5 rounded-lg px-3 text-[15px] font-medium transition-colors";

function MoreSheet({ open, onClose, pathname, items, onHelp }: { open: boolean; onClose: () => void; pathname: string; items: NavItem[]; onHelp: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label="More"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="mb-0 mt-auto w-full max-w-full rounded-t-2xl border-t border-ui-line bg-ui-side p-0 text-ui-text md:hidden"
    >
      {open && (
        <div className="px-5 pb-[max(20px,env(safe-area-inset-bottom))] pt-2.5">
          <span className="mx-auto block h-1 w-9 rounded-full bg-ui-control-hover" aria-hidden />
          <div className="mt-2 flex items-center justify-between">
            <h2 className="text-[21px] font-semibold leading-7">More</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="flex size-11 items-center justify-center rounded-md bg-ui-control text-ui-text transition-colors hover:bg-ui-control-hover">
              <X size={20} strokeWidth={1.7} />
            </button>
          </div>
          <ul className="mt-4 space-y-1.5">
            {items.map(({ label, href, icon: Icon }) => {
              const active = isActive(pathname, href);
              return (
                <li key={href}>
                  <Link href={href} onClick={onClose} aria-current={active ? "page" : undefined} className={`${row} ${active ? "bg-ui-active text-ui-accent" : "hover:bg-ui-control"}`}>
                    <Icon size={20} strokeWidth={1.7} /> {label}
                    <ChevronRight size={18} strokeWidth={1.7} className="ml-auto text-ui-muted" />
                  </Link>
                </li>
              );
            })}
            <li>
              <button type="button" onClick={onHelp} className={`${row} hover:bg-ui-control`}>
                <CircleHelp size={20} strokeWidth={1.7} /> Help &amp; shortcuts
                <ChevronRight size={18} strokeWidth={1.7} className="ml-auto text-ui-muted" />
              </button>
            </li>
          </ul>
        </div>
      )}
    </dialog>
  );
}
