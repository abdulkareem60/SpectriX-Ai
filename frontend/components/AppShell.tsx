"use client";

import { useState } from "react";
import BottomNav from "./BottomNav";
import { ConsoleDataProvider } from "./console/ConsoleData";
import HelpDialog from "./console/HelpDialog";
import RecoveryCodeDialog from "./console/RecoveryCodeDialog";
import AlertBar from "./response/AlertBar";
import { ResponseDataProvider } from "./response/ResponseData";
import Sidebar from "./Sidebar";
import { useIsDark } from "./ThemeToggle";
import TopHeader from "./TopHeader";
import { usePageShortcuts } from "@/lib/shortcuts";

export default function AppShell({ children }: { children: React.ReactNode }) {
  const [helpOpen, setHelpOpen] = useState(false);
  useIsDark(); // applies the saved theme on every console page
  const openHelp = () => setHelpOpen(true);
  usePageShortcuts((e) => {
    if (e.key === "?") openHelp();
  });

  return (
    <ConsoleDataProvider onHelp={openHelp}>
      <ResponseDataProvider>
      {/* Tablet: header across the top with the icon rail below it. Desktop: full-height sidebar beside the header. */}
      <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden bg-ui-page text-ui-text md:grid-cols-[72px_minmax(0,1fr)] xl:grid-cols-[200px_minmax(0,1fr)]">
        <a href="#main" className="sr-only z-50 rounded-md bg-ui-solid px-3 py-2 text-sm font-semibold text-ui-on-solid focus:not-sr-only focus:absolute focus:left-3 focus:top-3">
          Skip to content
        </a>
        <TopHeader />
        <Sidebar onHelp={openHelp} />
        <main id="main" tabIndex={-1} className="min-w-0 overflow-y-auto outline-none">
          <div className="sticky top-0 z-20">
            <AlertBar />
          </div>
          {children}
        </main>
        <BottomNav onHelp={openHelp} />
      </div>
      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <RecoveryCodeDialog />
      </ResponseDataProvider>
    </ConsoleDataProvider>
  );
}
