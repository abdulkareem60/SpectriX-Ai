import AppShell from "@/components/AppShell";

/** Signed-in area: navigation, header and the operator pages (dashboard, incidents, zones, settings). */
export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="console">
      <AppShell>{children}</AppShell>
    </div>
  );
}
