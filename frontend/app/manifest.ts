import type { MetadataRoute } from "next";

/** Lets phones add the dashboard to the Home Screen. iPhones show notifications only for a site added this way. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "SpectriX Ai",
    short_name: "SpectriX Ai",
    description: "AI-assisted surveillance and safety monitoring",
    id: "/",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#0e151f",
    theme_color: "#0e151f",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
