// Content shared by the public website pages (app/(marketing)). Statuses follow the capability table in the
// website spec: nothing is "Available" until a real-camera test is recorded and customers use it.

export type Status = "Available" | "Early access" | "In development" | "Planned";

export const SITE_NAME = "SpectriX AI";

/** Absolute origin for canonical URLs, Open Graph and the sitemap. */
export const SITE_URL = (() => {
  const explicit = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const vercel = (process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL ?? "").trim();
  return vercel ? `https://${vercel}` : "http://localhost:3000";
})();

/** Where "Book a demo" requests go. Unset until the owner names an inbox. */
export const SALES_EMAIL = (process.env.NEXT_PUBLIC_SALES_EMAIL ?? "").trim();

export const navItems = [
  { href: "/platform", label: "Platform" },
  { href: "/ai-capabilities", label: "AI capabilities" },
  { href: "/solutions", label: "Solutions" },
  { href: "/pricing", label: "Pricing" },
] as const;

export type Capability = {
  slug: string;
  name: string;
  group: "Foundation" | "Security and safety" | "Operations" | "System";
  status: Status;
  summary: string;
  media?: string;
};

export const capabilities: Capability[] = [
  {
    slug: "person-detection",
    name: "Person detection and tracking",
    group: "Foundation",
    status: "Early access",
    summary: "Finds every person in the frame and follows each one, so one person walking through is one event, not fifty.",
    media: "/marketing/cap-tracking.jpg",
  },
  {
    slug: "restricted-zone-alerts",
    name: "Restricted-zone alerts",
    group: "Security and safety",
    status: "Early access",
    summary: "You draw the zone. When a person enters it, you get an incident with a snapshot and an alert on your phone.",
    media: "/marketing/cap-zone.jpg",
  },
  {
    slug: "loitering",
    name: "Loitering",
    group: "Security and safety",
    status: "Planned",
    summary: "Alert when someone stays inside a zone for longer than you allow.",
  },
  {
    slug: "line-crossing",
    name: "Line crossing",
    group: "Security and safety",
    status: "Planned",
    summary: "Alert when someone crosses a line you draw, in the direction you choose.",
  },
  {
    slug: "registered-staff-check",
    name: "Registered staff face check",
    group: "Security and safety",
    status: "In development",
    summary: "Optional and off unless you enrol people. When the zone camera sees a clear face, it compares it with photos of consenting staff and contractors and notes a likely match and whether they were authorised there. Tested with test identities only; in testing it recognised 1 of 6 entries by enrolled people. Never names someone it cannot match and never changes the alert.",
  },
  {
    slug: "people-counting",
    name: "People count",
    group: "Operations",
    status: "Early access",
    summary: "How many people each camera sees right now, shown beside the live view. Counting accuracy is not yet measured.",
    media: "/marketing/cap-count.jpg",
  },
  {
    slug: "occupancy",
    name: "Occupancy and capacity alerts",
    group: "Operations",
    status: "Planned",
    summary: "Alert when a space holds more people than its limit.",
  },
  {
    slug: "camera-health",
    name: "Camera health",
    group: "System",
    status: "Planned",
    summary: "Alert when a camera goes offline or its view is blocked.",
  },
];

export const industries = [
  {
    slug: "warehousing",
    name: "Warehousing and logistics",
    zones: "Forklift aisles, loading bays, high racking",
    problem: "People walking into aisles where forklifts are working.",
    media: "/marketing/flow-warehouse-poster.jpg",
    clip: "warehouse",
  },
  {
    slug: "manufacturing",
    name: "Manufacturing",
    zones: "Machine guards, press areas, hazard bays",
    problem: "Staff stepping inside a machine's danger area while it runs.",
    media: "/marketing/flow-manufacturing-poster.jpg",
    clip: "manufacturing",
  },
  {
    slug: "retail",
    name: "Retail",
    zones: "Stockrooms, cash offices, after-hours floor",
    problem: "Someone in the stockroom or cash office when nobody should be.",
    media: "/marketing/flow-retail-poster.jpg",
    clip: "retail",
  },
  {
    slug: "commercial-property",
    name: "Commercial property",
    zones: "Plant rooms, roofs, car parks",
    problem: "Unauthorised access to plant rooms and roofs.",
    media: "/marketing/flow-property-poster.jpg",
    clip: "property",
  },
  {
    slug: "education",
    name: "Education",
    zones: "Labs, staff areas, perimeters",
    problem: "Students in labs or staff areas without supervision.",
    media: "/marketing/flow-education-poster.jpg",
    clip: "education",
  },
] as const;

/** Page metadata with the full Open Graph block: a page's openGraph replaces the layout's, so every page sets it all. */
export function pageMetadata({ title, description, path, absoluteTitle = false }: { title: string; description: string; path: string; absoluteTitle?: boolean }) {
  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website" as const,
      siteName: SITE_NAME,
      locale: "en",
      url: path,
      title: absoluteTitle ? title : `${title} | ${SITE_NAME}`,
      description,
      images: [{ url: "/marketing/og.jpg", width: 1200, height: 630, alt: "Two people inside a marked warehouse zone, boxed in red by the SpectriX AI detector" }],
    },
    twitter: { card: "summary_large_image" as const },
  };
}
