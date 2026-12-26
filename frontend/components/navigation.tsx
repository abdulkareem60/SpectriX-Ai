import { ChartColumn, FileText, LayoutGrid, Settings2, TriangleAlert, UserCheck } from "lucide-react";

/** The design's Zones icon: a tilted four-sided boundary. */
export function ZoneIcon({ size = 20, strokeWidth = 1.7, className }: { size?: number; strokeWidth?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" className={className} aria-hidden>
      <path d="M2.5 5 16.7 2.5 17.5 14.6 4.6 17.5Z" />
    </svg>
  );
}

export interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
}

/** Roles that see the supervisor pages. Only a hint for the navigation: each page and the API decide access. */
export const SUPERVISOR_ROLES = ["supervisor", "admin"];
export const isSupervisor = (role: string | null | undefined) => SUPERVISOR_ROLES.includes(role ?? "");

export const DASHBOARD: NavItem = { label: "Dashboard", href: "/dashboard", icon: LayoutGrid };
export const INCIDENTS: NavItem = { label: "Incidents", href: "/incidents", icon: TriangleAlert };
export const ZONES: NavItem = { label: "Zones", href: "/zones", icon: ZoneIcon };
export const ANALYTICS: NavItem = { label: "Analytics", href: "/analytics", icon: ChartColumn };
export const REPORTS: NavItem = { label: "Reports", href: "/reports", icon: FileText };
export const PEOPLE: NavItem = { label: "Registered people", href: "/people", icon: UserCheck };
export const SETTINGS: NavItem = { label: "Settings", href: "/settings", icon: Settings2 };

/** Sidebar groups; Settings sits at the bottom of the sidebar. Every role sees every page; a page explains when it is for supervisors only. */
export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  { label: "WORKSPACE", items: [DASHBOARD, INCIDENTS, ZONES] },
  { label: "INSIGHTS", items: [ANALYTICS, REPORTS] },
  { label: "PEOPLE", items: [PEOPLE] },
];

/** Pages reached from "More" in the phone navigation. */
export const MORE_ITEMS: NavItem[] = [ANALYTICS, REPORTS, PEOPLE, SETTINGS];

export const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);
