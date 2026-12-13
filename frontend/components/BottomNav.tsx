"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CircleHelp } from "lucide-react";
import { NAV_ITEMS, isActive } from "./navigation";
import { useConsoleData } from "./console/ConsoleData";

const item = "relative flex h-14 flex-1 flex-col items-center justify-center gap-1.5 rounded-lg text-[11px] font-medium transition-colors";

/** Phone navigation. Settings is in the account menu. */
export default function BottomNav({ onHelp }: { onHelp: () => void }) {
  const pathname = usePathname();
  const { newCount } = useConsoleData();
  return (
    <nav aria-label="Main" className="flex shrink-0 gap-1 border-t border-ui-line bg-ui-side px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2.5 md:hidden">
      {NAV_ITEMS.slice(0, 3).map(({ label, href, icon: Icon }) => {
        const active = isActive(pathname, href);
        return (
          <Link key={href} href={href} aria-current={active ? "page" : undefined} className={`${item} ${active ? "text-ui-accent" : "text-ui-muted hover:text-ui-text"}`}>
            <Icon size={20} strokeWidth={1.7} />
            {label}
            {href === "/incidents" && newCount && newCount !== "0" && (
              <span className="absolute left-1/2 top-0.5 ml-2 rounded-[5px] bg-ui-danger-pill px-1 text-[10px] font-semibold leading-4 text-ui-danger">
                {newCount}
                <span className="sr-only"> new</span>
              </span>
            )}
          </Link>
        );
      })}
      <button type="button" onClick={onHelp} className={`${item} text-ui-muted hover:text-ui-text`}>
        <CircleHelp size={20} strokeWidth={1.7} /> Help
      </button>
    </nav>
  );
}
