import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/marketing/site";

// Public website pages only; the operator console is never listed.
const pages = ["/", "/platform", "/ai-capabilities", "/solutions", "/pricing", "/book-a-demo", "/credits"];

export default function sitemap(): MetadataRoute.Sitemap {
  return pages.map((p) => ({ url: `${SITE_URL}${p === "/" ? "" : p}`, changeFrequency: "monthly", priority: p === "/" ? 1 : 0.7 }));
}
