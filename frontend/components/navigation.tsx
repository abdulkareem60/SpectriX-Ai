import { LayoutGrid, Settings2, TriangleAlert } from "lucide-react";

/** The design's Zones icon: a tilted four-sided boundary. */
export function ZoneIcon({ size = 20, strokeWidth = 1.7, className }: { size?: number; strokeWidth?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" className={className} aria-hidden>
      <path d="M2.5 5 16.7 2.5 17.5 14.6 4.6 17.5Z" />
    </svg>
  );
}

export const NAV_ITEMS = [
  { label: "Dashboard", href: "/dashboard", icon: LayoutGrid },
  { label: "Incidents", href: "/incidents", icon: TriangleAlert },
  { label: "Zones", href: "/zones", icon: ZoneIcon },
  { label: "Settings", href: "/settings", icon: Settings2 },
];

export const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);
