// Pricing (T10, launch state = quotation based; spec in design/website-v1/README.md). No list prices.
import type { Metadata } from "next";
import { ButtonLink, CheckList, Container, CtaBand, Faq, JsonLd, Section, SectionHeader, StatusBadge } from "@/components/marketing/ui";
import type { Status } from "@/lib/marketing/site";

export const metadata: Metadata = {
  title: "Pricing: quoted per camera, with a supervised pilot first",
  description:
    "How SpectriX AI pricing works: you pay for the cameras you monitor, with no video storage fees. Plans are quoted during early access, starting with a pilot.",
  alternates: { canonical: "/pricing" },
  openGraph: { url: "/pricing" },
};

type Plan = { name: string; status: Status; who: string; cta: string; href: string; featured?: boolean };
const plans: Plan[] = [
  { name: "Pilot", status: "Early access", who: "Prove it on your site. Supervised, with written pass criteria, up to 4 cameras.", cta: "Ask about a pilot", href: "/book-a-demo?interest=pilot", featured: true },
  { name: "Essentials", status: "Early access", who: "One site, phone and laptop cameras, after a pilot has passed.", cta: "Request a quote", href: "/book-a-demo?interest=essentials" },
  { name: "Professional", status: "Planned", who: "Several sites, CCTV cameras and team roles.", cta: "Join the list", href: "/book-a-demo?interest=professional" },
  { name: "Enterprise", status: "Planned", who: "Single sign-on, custom terms and on-site options.", cta: "Talk to us", href: "/book-a-demo?interest=enterprise" },
];

const included = [
  "Operator accounts with sign-in",
  "One snapshot saved with every incident",
  "Zone changes applied without restarting",
  "PDF and Excel incident exports",
  "No face recognition, no video archive",
  "Written pass criteria for every pilot",
];

type Cell = true | Status | string;
const table: { group: string; rows: { name: string; cells: [Cell, Cell, Cell, Cell] }[] }[] = [
  {
    group: "Cameras",
    rows: [
      { name: "Phone and laptop cameras", cells: [true, true, true, true] },
      { name: "Cameras per live session", cells: ["Up to 4", "Up to 4", "Quoted", "Quoted"] },
      { name: "IP cameras (RTSP, ONVIF)", cells: ["Planned", "Planned", "Planned", "Planned"] },
    ],
  },
  {
    group: "Detection",
    rows: [
      { name: "Person detection and tracking", cells: [true, true, true, true] },
      { name: "Restricted-zone alerts", cells: [true, true, true, true] },
      { name: "Loitering and line crossing", cells: ["Planned", "Planned", "Planned", "Planned"] },
    ],
  },
  {
    group: "Incidents and reports",
    rows: [
      { name: "Incident list with snapshots", cells: [true, true, true, true] },
      { name: "PDF and Excel export", cells: [true, true, true, true] },
      { name: "Assign and close incidents as a team", cells: ["In development", "In development", "In development", "In development"] },
    ],
  },
  {
    group: "Security",
    rows: [
      { name: "Operator sign-in", cells: [true, true, true, true] },
      { name: "Single sign-on", cells: ["Planned", "Planned", "Planned", "Planned"] },
    ],
  },
  {
    group: "Support",
    rows: [{ name: "Setup with our team", cells: [true, true, true, true] }],
  },
];

const buySteps = ["Request a quote", "Demo with your camera layout", "Supervised pilot", "Order. Payment terms on request"];

const faqs = [
  { q: "Why no public prices yet?", a: "Most of the cost is GPU time per camera, and that depends on how many hours a day you monitor. During early access we quote what you would actually pay rather than publish a number that may not fit." },
  { q: "Is there a free trial?", a: "Instead of a self-serve trial we run a supervised pilot on your site, with pass criteria agreed in writing before it starts." },
  { q: "What does the pilot cost?", a: "Pilot terms are agreed case by case during early access. We tell you before anything starts." },
  { q: "Can I cancel?", a: "Terms are agreed with each customer during early access. If a pilot does not meet its criteria, there is nothing to continue." },
  { q: "Do you charge for storage?", a: "No. Video is not archived, so there is nothing to store except incident records and one snapshot each." },
  { q: "How long is incident data kept?", a: "Retention and deletion policies are being finalised and will be published before general release." },
];

function CellView({ c }: { c: Cell }) {
  if (c === true)
    return (
      <span className="text-brand">
        <span aria-hidden>✓</span>
        <span className="sr-only">Included</span>
      </span>
    );
  if (c === "Planned" || c === "In development" || c === "Early access") return <StatusBadge status={c} />;
  return <span className="text-sm">{c}</span>;
}

export default function PricingPage() {
  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
        }}
      />
      <section aria-labelledby="pricing-page-title" className="bg-bg pb-12 pt-12 sm:pt-20">
        <Container>
          <SectionHeader
            as="h1"
            id="pricing-page-title"
            eyebrow="Pricing"
            title="How SpectriX AI pricing works"
            lede="You pay for the cameras you monitor. There are no video storage fees, because no video is archived. Plans are quoted while early access runs."
          />
        </Container>
      </section>

      <Section labelledBy="plans-title" className="!pt-0 sm:!pt-0">
        <h2 id="plans-title" className="sr-only">
          Plans
        </h2>
        <ul className="grid gap-6 sm:grid-cols-2 xl:grid-cols-4">
          {plans.map((p) => (
            <li key={p.name} className={`flex flex-col rounded-xl border bg-card p-6 ${p.featured ? "border-brand shadow-[var(--float)]" : "border-line"}`}>
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-xl font-semibold">{p.name}</h3>
                <StatusBadge status={p.status} />
              </div>
              <p className="mt-5 text-2xl font-semibold tracking-[-0.01em]">Pricing on request</p>
              <p className="mt-3 flex-1 text-[15px] leading-6 text-fg2">{p.who}</p>
              <ButtonLink href={p.href} variant={p.featured ? "primary" : "secondary"} className="mt-6 w-full">
                {p.cta}
              </ButtonLink>
            </li>
          ))}
        </ul>
      </Section>

      <Section tone="card" labelledBy="included-title">
        <div className="grid gap-12 lg:grid-cols-2">
          <SectionHeader id="included-title" eyebrow="Every plan" title="Included, whatever you choose" />
          <CheckList items={included} />
        </div>
      </Section>

      <Section labelledBy="drivers-title">
        <SectionHeader
          id="drivers-title"
          eyebrow="Quotation"
          title="What drives the price"
          lede="The number of cameras, the hours monitored per day, and the plan. That is all; there is no storage charge."
        />
      </Section>

      <Section labelledBy="compare-title" className="!pt-0 sm:!pt-0">
        <h2 id="compare-title" className="text-2xl font-semibold tracking-[-0.01em]">
          Compare plans
        </h2>
        <div className="mt-6 overflow-x-auto rounded-xl border border-line bg-card">
          <table className="w-full min-w-[720px] text-left">
            <caption className="sr-only">Plan comparison. Planned and In development features are not available yet.</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="p-4 text-sm font-semibold text-fg3">
                  Feature
                </th>
                {plans.map((p) => (
                  <th key={p.name} scope="col" className="p-4 text-sm font-semibold">
                    {p.name}
                  </th>
                ))}
              </tr>
            </thead>
            {table.map((g) => (
              <tbody key={g.group}>
                <tr className="bg-raised">
                  <th scope="colgroup" colSpan={5} className="px-4 py-2 text-[13px] font-semibold uppercase tracking-[0.06em] text-fg3">
                    {g.group}
                  </th>
                </tr>
                {g.rows.map((r) => (
                  <tr key={r.name} className="border-t border-line">
                    <th scope="row" className="p-4 text-[15px] font-medium">
                      {r.name}
                    </th>
                    {r.cells.map((c, i) => (
                      <td key={i} className="p-4">
                        <CellView c={c} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </Section>

      <Section tone="card" labelledBy="buy-title">
        <SectionHeader id="buy-title" eyebrow="How to buy" title="Four steps, no surprises" />
        <ol className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {buySteps.map((s, i) => (
            <li key={s} className="border-t-2 border-brand pt-5">
              <p className="font-mono text-sm text-fg3">0{i + 1}</p>
              <p className="mt-1 text-lg font-semibold">{s}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section labelledBy="pfaq-title">
        <div className="grid gap-12 lg:grid-cols-[1fr_2fr]">
          <SectionHeader id="pfaq-title" eyebrow="FAQ" title="Pricing questions" />
          <Faq items={faqs} />
        </div>
      </Section>

      <CtaBand
        title="Request a quote"
        body="Tell us your cameras, zones and hours. We reply with a pilot plan and an honest estimate."
        primary={{ href: "/book-a-demo?interest=quote", label: "Request a quote" }}
      />
    </>
  );
}
