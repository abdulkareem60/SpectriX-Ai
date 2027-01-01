// Public website footer (Figma: Footer desktop 3:56, Footer mobile 3:108). Only links to pages that exist.
import Link from "next/link";
import Wordmark from "@/components/marketing/Wordmark";

const columns = [
  {
    title: "Product",
    links: [
      ["Platform", "/platform"],
      ["AI capabilities", "/ai-capabilities"],
      ["How an alert is decided", "/ai-capabilities#how-zone-alerts-work"],
      ["Pricing", "/pricing"],
    ],
  },
  {
    title: "Solutions",
    links: [
      ["Warehousing", "/solutions#warehousing"],
      ["Manufacturing", "/solutions#manufacturing"],
      ["Retail", "/solutions#retail"],
      ["Commercial property", "/solutions#commercial-property"],
      ["Education", "/solutions#education"],
    ],
  },
  {
    title: "Company",
    links: [
      ["Book a demo", "/book-a-demo"],
      ["Operator sign in", "/login"],
      ["Footage credits", "/credits"],
    ],
  },
] as const;

export default function Footer() {
  return (
    <footer className="border-t border-line bg-card">
      <div className="mx-auto grid max-w-[1376px] gap-10 px-5 py-14 sm:px-8 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div>
          <Link href="/" aria-label="SpectriX AI home" className="inline-flex h-11 items-center text-fg">
            <Wordmark />
          </Link>
          <p className="mt-3 max-w-[300px] text-sm leading-[22px] text-fg2">
            Restricted-zone alerts with snapshot evidence. Early access, with supervised pilots.
          </p>
        </div>
        {columns.map((c) => (
          <nav key={c.title} aria-label={c.title}>
            <h2 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-fg3">{c.title}</h2>
            <ul className="mt-3">
              {c.links.map(([label, href]) => (
                <li key={href}>
                  <Link href={href} className="inline-flex min-h-10 items-center text-sm text-fg2 hover:text-fg">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-line">
        <div className="mx-auto flex max-w-[1376px] flex-col gap-2 px-5 py-6 text-[13px] text-fg3 sm:flex-row sm:justify-between sm:px-8">
          <p>
            © 2026 SpectriX AI · Product pictures are real detector output on licensed stock footage; industry scenes are
            AI-generated.{" "}
            <Link href="/credits" className="underline underline-offset-2 hover:text-fg">
              Credits
            </Link>
          </p>
          <p>Retention and deletion policies are being finalised and will be published before general release.</p>
        </div>
      </div>
    </footer>
  );
}
