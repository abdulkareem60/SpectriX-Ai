"use client";

// Public website header (Figma: Nav desktop 3:5, Nav mobile 3:39). Light only; the console keeps its own chrome.
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import Wordmark from "@/components/marketing/Wordmark";
import { navItems } from "@/lib/marketing/site";

export default function Header() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const linkClass = (href: string) =>
    `inline-flex h-10 items-center rounded-md px-3 text-[15px] font-medium transition-colors ${
      pathname === href ? "text-fg" : "text-fg2 hover:text-fg"
    }`;

  return (
    <header className="sticky top-0 z-50 border-b border-line bg-bg/90 backdrop-blur-md">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:rounded-md focus:bg-card focus:px-3 focus:py-2">
        Skip to content
      </a>
      <div className="mx-auto flex h-16 max-w-[1376px] items-center justify-between gap-6 px-5 sm:px-8">
        <Link href="/" aria-label="SpectriX AI home" className="inline-flex h-11 items-center text-fg">
          <Wordmark />
        </Link>

        <nav aria-label="Main" className="hidden lg:block">
          <ul className="flex items-center gap-1">
            {navItems.map((n) => (
              <li key={n.href}>
                <Link href={n.href} className={linkClass(n.href)} aria-current={pathname === n.href ? "page" : undefined}>
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="flex items-center gap-2">
          <Link href="/login" className="hidden h-10 items-center rounded-md px-3 text-[15px] font-medium text-fg2 hover:text-fg sm:inline-flex">
            Operator sign in
          </Link>
          <Link
            href="/book-a-demo"
            className="hidden h-10 items-center rounded-lg bg-brand px-4 text-sm font-medium text-white transition-colors hover:bg-brand-hover sm:inline-flex"
          >
            Book a demo
          </Link>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? "Close menu" : "Open menu"}
            className="flex size-11 items-center justify-center rounded-md text-fg lg:hidden"
          >
            {open ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </div>

      {open && (
        <nav id="mobile-nav" aria-label="Main" className="border-t border-line bg-bg px-5 pb-6 pt-2 lg:hidden">
          <ul>
            {navItems.map((n) => (
              <li key={n.href} className="border-b border-line">
                <Link href={n.href} onClick={() => setOpen(false)} className="flex h-14 items-center text-lg font-medium text-fg">
                  {n.label}
                </Link>
              </li>
            ))}
            <li className="border-b border-line">
              <Link href="/login" onClick={() => setOpen(false)} className="flex h-14 items-center text-lg font-medium text-fg2">
                Operator sign in
              </Link>
            </li>
          </ul>
          <Link
            href="/book-a-demo"
            onClick={() => setOpen(false)}
            className="mt-6 flex h-12 items-center justify-center rounded-lg bg-brand font-medium text-white"
          >
            Book a demo
          </Link>
        </nav>
      )}
    </header>
  );
}
