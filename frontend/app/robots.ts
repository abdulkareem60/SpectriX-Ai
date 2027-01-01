import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/marketing/site";

// Indexing is off unless NEXT_PUBLIC_SITE_INDEXABLE=true (set only for the production website, never staging).
export default function robots(): MetadataRoute.Robots {
  const indexable = process.env.NEXT_PUBLIC_SITE_INDEXABLE === "true";
  return {
    rules: indexable
      ? [{ userAgent: "*", allow: "/", disallow: ["/dashboard", "/incidents", "/zones", "/people", "/reports", "/analytics", "/settings", "/camera", "/login"] }]
      : [{ userAgent: "*", disallow: "/" }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
