// AI Capabilities (Figma: "AI Capabilities — desktop" 10:766; mobile from the handover spec).
import type { Metadata } from "next";
import { Ban } from "lucide-react";
import { CapabilityCard, Container, CtaBand, FootageFrame, Section, SectionHeader, StatusBadge, TextLink } from "@/components/marketing/ui";
import { capabilities, type Capability, type Status, pageMetadata } from "@/lib/marketing/site";

export const metadata: Metadata = pageMetadata({
  title: "AI capabilities: person detection, zone alerts and people counting",
  description:
    "What SpectriX AI detects today and what is planned: person detection and tracking, restricted-zone intrusion alerts, people counting, loitering, line crossing and camera health.",
  path: "/ai-capabilities",
});

const groups: Capability["group"][] = ["Foundation", "Security and safety", "Operations", "System"];

const legend: { status: Status; meaning: string }[] = [
  { status: "Early access", meaning: "Built and running in supervised pilots." },
  { status: "In development", meaning: "Being built now." },
  { status: "Planned", meaning: "On the roadmap, not started." },
];

const rule = [
  { name: "Who counts", value: "People only", note: "Vehicles, animals and objects are ignored." },
  { name: "Minimum confidence", value: "0.40", note: "Weaker detections never start an entry." },
  { name: "Point that must be inside", value: "Body centre", note: "The middle of the person's box, so a partly hidden person still counts." },
  { name: "Frames to confirm an entry", value: "3 in a row", note: "One stray frame does not alert." },
  { name: "Frames to confirm an exit", value: "5 in a row", note: "Brief occlusion does not end the visit." },
  { name: "Same person re-entering", value: "30 s quiet time", note: "Stepping in and out does not flood the alert list." },
];

const notBuilt = [
  "Recognise visitors or the public: the face check in development only compares with enrolled, consenting staff",
  "Record or archive video: one snapshot is kept per alert",
  "Act on its own: every alert goes to a person to review",
  "Connect to CCTV recorders yet: RTSP and ONVIF are planned",
];

export default function CapabilitiesPage() {
  return (
    <>
      <section aria-labelledby="cap-page-title" className="bg-bg pb-12 pt-12 sm:pt-20">
        <Container>
          <SectionHeader
            as="h1"
            id="cap-page-title"
            eyebrow="AI capabilities"
            title="What SpectriX AI detects, and how sure it needs to be"
            lede="Each capability is labelled with what it is today. If it says Planned, it is not built, and we will not sell it as if it were."
          />
          <dl className="mt-10 grid gap-4 sm:grid-cols-3">
            {legend.map((l) => (
              <div key={l.status} className="rounded-xl border border-line bg-card p-4">
                <dt>
                  <StatusBadge status={l.status} />
                </dt>
                <dd className="mt-2 text-sm text-fg2">{l.meaning}</dd>
              </div>
            ))}
          </dl>
          <nav aria-label="Capability groups" className="mt-8 flex flex-wrap gap-2">
            {groups.map((g) => (
              <a
                key={g}
                href={`#${g.toLowerCase().replace(/\s+/g, "-")}`}
                className="inline-flex h-10 items-center rounded-full border border-line-strong bg-card px-4 text-sm font-medium hover:border-fg3"
              >
                {g}
              </a>
            ))}
          </nav>
        </Container>
      </section>

      {groups.map((g, gi) => {
        const items = capabilities.filter((c) => c.group === g);
        const id = g.toLowerCase().replace(/\s+/g, "-");
        return (
          <Section key={g} tone={gi % 2 ? "card" : "page"} id={id} labelledBy={`${id}-title`} className="!py-12 sm:!py-16">
            <h2 id={`${id}-title`} className="text-2xl font-semibold tracking-[-0.01em]">
              {g}
            </h2>
            <ul className="mt-8 grid items-start gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((c) => (
                <li key={c.slug} id={c.slug} className="scroll-mt-24">
                  <CapabilityCard capability={c} />
                </li>
              ))}
            </ul>
          </Section>
        );
      })}

      <Section tone="tint" id="how-zone-alerts-work" labelledBy="rule-title">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.2fr]">
          <div>
            <SectionHeader
              id="rule-title"
              eyebrow="Under the hood"
              title="How a restricted-zone alert is decided"
              lede="The rule is deliberately simple so you can predict it. These are the values every pilot starts with."
            />
            <FootageFrame
              className="mt-8"
              src="/marketing/rule-frame.jpg"
              alt="A person inside a marked zone with a red box; other people outside the zone have cyan boxes."
              note="Real SpectriX detector output, run on licensed stock footage (Pexels). The zone was drawn for this demo; not a customer site."
              sizes="(min-width: 1024px) 520px, 100vw"
            />
          </div>
          <dl className="divide-y divide-line self-start rounded-xl border border-line bg-card">
            {rule.map((r) => (
              <div key={r.name} className="grid gap-1 p-5 sm:grid-cols-[1fr_auto] sm:gap-6">
                <dt className="font-semibold">{r.name}</dt>
                <dd className="font-mono text-sm font-semibold text-brand sm:row-span-2 sm:self-center sm:text-right">{r.value}</dd>
                <dd className="text-sm text-fg2">{r.note}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section labelledBy="notbuilt-title">
        <div className="grid gap-12 lg:grid-cols-2">
          <SectionHeader
            id="notbuilt-title"
            eyebrow="Boundaries"
            title="What SpectriX AI does not do today"
            lede="Worth knowing before a pilot, so nobody is surprised later."
          />
          <ul className="grid gap-3">
            {notBuilt.map((t) => (
              <li key={t} className="flex gap-3 rounded-xl border border-line bg-card p-4">
                <Ban aria-hidden size={18} className="mt-0.5 shrink-0 text-fg3" />
                <span>{t}</span>
              </li>
            ))}
          </ul>
        </div>
      </Section>

      <Section tone="card" labelledBy="request-title" className="!pt-0 sm:!pt-0">
        <div className="rounded-xl border border-line bg-bg p-8 sm:flex sm:items-center sm:justify-between sm:gap-8">
          <div>
            <h2 id="request-title" className="text-xl font-semibold">Need a capability that is not listed?</h2>
            <p className="mt-2 text-fg2">Tell us the area, the camera and what should trigger an alert. Requests shape the roadmap.</p>
          </div>
          <div className="mt-4 shrink-0 sm:mt-0">
            <TextLink href="/book-a-demo?interest=roadmap">Request a capability</TextLink>
          </div>
        </div>
      </Section>

      <CtaBand />
    </>
  );
}
