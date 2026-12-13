"use client";

import { useState } from "react";
import { ConsoleDataProvider } from "./console/ConsoleData";
import Dialog from "./console/Dialog";
import HelpDialog from "./console/HelpDialog";
import Sidebar from "./Sidebar";
import TopHeader from "./TopHeader";
import { usePageShortcuts } from "@/lib/shortcuts";

interface AppShellProps {
  children: React.ReactNode;
}

export default function AppShell({ children }: AppShellProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  const openHelp = () => {
    setMenuOpen(false);
    setHelpOpen(true);
  };
  usePageShortcuts((e) => {
    if (e.key === "?") setHelpOpen(true);
  });

  return (
    <ConsoleDataProvider>
      <div className="flex h-dvh overflow-hidden bg-ui-page text-ui-text">
        <a href="#main" className="sr-only z-50 rounded-md bg-ui-solid px-3 py-2 text-sm font-semibold text-ui-on-solid focus:not-sr-only focus:absolute focus:left-3 focus:top-3">
          Skip to content
        </a>
        <aside className="hidden w-[200px] shrink-0 overflow-y-auto lg:block">
          <Sidebar onHelp={openHelp} />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <TopHeader onMenu={() => setMenuOpen(true)} />
          <main id="main" tabIndex={-1} className="flex-1 overflow-y-auto outline-none">
            {children}
          </main>
        </div>
      </div>
      <Dialog open={menuOpen} onClose={closeMenu} label="Menu" className="ml-0! my-0! h-dvh max-h-none! w-[264px] rounded-none! bg-ui-side!">
        <Sidebar onNavigate={closeMenu} onHelp={openHelp} />
      </Dialog>
      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </ConsoleDataProvider>
  );
}
