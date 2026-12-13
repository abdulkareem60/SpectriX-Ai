import { Inter } from "next/font/google";
import AppShell from "@/components/AppShell";

// Self-hosted at build time by next/font: the browser makes no request to Google.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

/** Signed-in area: sidebar, header and the operator pages (dashboard, incidents, settings). */
export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`console ${inter.variable}`}>
      <AppShell>{children}</AppShell>
    </div>
  );
}
