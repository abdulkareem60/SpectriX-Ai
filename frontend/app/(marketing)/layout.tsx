import type { Metadata } from "next";
import Header from "@/components/marketing/Header";
import Footer from "@/components/marketing/Footer";
import { JsonLd } from "@/components/marketing/ui";
import { SITE_NAME, SITE_URL } from "@/lib/marketing/site";

// The public website. The operator console ((console), /login, /camera) keeps the root layout's own look.
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: `${SITE_NAME}: restricted-zone alerts from your cameras`, template: `%s | ${SITE_NAME}` },
  description:
    "SpectriX AI watches the areas people must not enter and sends an alert with a snapshot when someone does. Early access with supervised pilots.",
  applicationName: SITE_NAME,
  openGraph: { type: "website", siteName: SITE_NAME, locale: "en" },
  twitter: { card: "summary_large_image" },
  // Staging must not be indexed. Set NEXT_PUBLIC_SITE_INDEXABLE=true only on the production website.
  robots: process.env.NEXT_PUBLIC_SITE_INDEXABLE === "true" ? undefined : { index: false, follow: false },
};

const organization = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: SITE_NAME,
  url: SITE_URL,
  logo: `${SITE_URL}/icon-512.png`,
};

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mk flex min-h-screen flex-col font-sans antialiased">
      <JsonLd data={organization} />
      <Header />
      <main id="main" className="flex-1">
        {children}
      </main>
      <Footer />
    </div>
  );
}
