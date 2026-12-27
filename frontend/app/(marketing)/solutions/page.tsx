// Solutions (built from the handover spec in design/website-v1/README.md; no Figma frame was drawn).
import type { Metadata } from "next";
import LoopVideo from "@/components/marketing/LoopVideo";
import { Container, CtaBand, Section, SectionHeader, StatusBadge, TextLink } from "@/components/marketing/ui";
import { industries, type Status, pageMetadata } from "@/lib/marketing/site";

export const metadata: Metadata = pageMetadata({
  title: "Solutions: forklift aisles, machine areas, stockrooms and plant rooms",
  description:
    "How SpectriX AI restricted-zone alerts fit warehousing, manufacturing, retail, commercial property and education sites, with the zones each one typically watches.",
  path: "/solutions",
});

const detail: Record<string, { example: string; alert: string; note: string }> = {
  warehousing: {
    example: "A pedestrian-free aisle while a forklift is picking, or the dock edge when a trailer is not at the door.",
    alert: "Person entered Forklift aisle 4 · Aisle camera",
    note: "Pair alerts with your traffic plan and training. SpectriX AI does not stop vehicles.",
  },
  manufacturing: {
    example: "The area inside a machine guard, a press or robot cell, or a bay that is closed for maintenance.",
    alert: "Person entered Press 2 guard area · Line camera",
    note: "Alerts are for review, not a safety interlock. Keep your guards and lockout procedures.",
  },
  retail: {
    example: "The stockroom, the cash office, or the shop floor after closing time.",
    alert: "Person entered Cash office · Back-of-house camera",
    note: "People are detected, not identified, so staff are not named in alerts.",
  },
  "commercial-property": {
    example: "Plant rooms, roof access, service corridors and the car park after hours.",
    alert: "Person entered Roof access · Stair camera",
    note: "During early access each site uses phone or laptop cameras; CCTV connection is planned.",
  },
  education: {
    example: "Labs and workshops outside lesson time, staff-only corridors and building-site hoarding.",
    alert: "Person entered Science lab 2 · Corridor camera",
    note: "No face recognition and no video archive, which keeps the conversation with parents simple.",
  },
};

const useCases: { name: string; status: Status; body: string }[] = [
  { name: "Restricted-area intrusion", status: "Early access", body: "Alert when a person enters an area that should be empty." },
  { name: "After-hours monitoring", status: "Early access", body: "Watch a closed area at night or at the weekend. Supervised sessions of up to 60 minutes today." },
  { name: "Workplace safety zones", status: "Early access", body: "Keep people out of machine and vehicle areas while they are working." },
  { name: "Occupancy monitoring", status: "Planned", body: "Alert when a room or zone holds more people than its limit." },
];

const pilotSteps = [
  { title: "Demo, 30 minutes", body: "We look at your site plan and camera positions and show the console with your kind of zone." },
  { title: "Pilot with pass criteria", body: "We agree in writing what the pilot must catch and how many false alerts are acceptable, then run it." },
  { title: "Decision", body: "You get the results against those criteria. Continue, change the setup, or stop with no commitment." },
];

export default function SolutionsPage() {
  return (
    <>
      <section aria-labelledby="sol-title" className="bg-bg pb-12 pt-12 sm:pb-16 sm:pt-20">
        <Container>
          <SectionHeader
            as="h1"
            id="sol-title"
            eyebrow="Solutions"
            title="Find what SpectriX AI does for a site like yours"
            lede="The zones differ by industry; the rule is the same. Draw the area, and SpectriX AI alerts the person on duty when someone enters it."
          />
          <nav aria-label="Industries" className="mt-8 flex flex-wrap gap-2">
            {industries.map((i) => (
              <a
                key={i.slug}
                href={`#${i.slug}`}
                className="inline-flex h-10 items-center rounded-full border border-line-strong bg-card px-4 text-sm font-medium hover:border-fg3"
              >
                {i.name}
              </a>
            ))}
          </nav>
        </Container>
      </section>

      {industries.map((ind, idx) => {
        const d = detail[ind.slug];
        return (
          <Section key={ind.slug} id={ind.slug} tone={idx % 2 ? "page" : "card"} labelledBy={`${ind.slug}-title`}>
            <div className={`grid items-center gap-10 lg:grid-cols-2 ${idx % 2 ? "lg:[&>*:first-child]:order-2" : ""}`}>
              <figure className="overflow-hidden rounded-xl bg-ink">
                <LoopVideo
                  className="aspect-video"
                  poster={ind.media}
                  label={`Illustrative AI-generated footage of a ${ind.name.toLowerCase()} site`}
                  sources={[
                    { src: `/marketing/flow-${ind.clip}-640.mp4`, type: "video/mp4", media: "(max-width: 639px)" },
                    { src: `/marketing/flow-${ind.clip}-960.webm`, type: "video/webm" },
                    { src: `/marketing/flow-${ind.clip}-960.mp4`, type: "video/mp4" },
                  ]}
                />
                <figcaption className="px-4 py-3 text-xs font-medium text-on-ink">
                  Illustrative footage, AI-generated with Google Flow. Not a customer site and not detector output.
                </figcaption>
              </figure>
              <div>
                <h2 id={`${ind.slug}-title`} className="text-[28px] font-semibold leading-[34px] tracking-[-0.02em] sm:text-[32px] sm:leading-[38px]">
                  {ind.name}
                </h2>
                <p className="mt-4 text-lg leading-[30px] text-fg2">{ind.problem}</p>
                <dl className="mt-6 grid gap-4">
                  <div>
                    <dt className="text-sm font-semibold text-fg3">Zones customers draw</dt>
                    <dd className="mt-1">{ind.zones}</dd>
                  </div>
                  <div>
                    <dt className="text-sm font-semibold text-fg3">For example</dt>
                    <dd className="mt-1">{d.example}</dd>
                  </div>
                  <div>
                    <dt className="text-sm font-semibold text-fg3">What the alert says</dt>
                    <dd className="mt-1 inline-block rounded-lg border border-line bg-bg px-3 py-2 font-mono text-[13px]">{d.alert}</dd>
                  </div>
                </dl>
                <p className="mt-6 border-l-2 border-line-strong pl-4 text-sm leading-[22px] text-fg2">{d.note}</p>
                <div className="mt-4">
                  <TextLink href={`/book-a-demo?interest=${ind.slug}`}>Talk to us about a {ind.name.split(" ")[0].toLowerCase()} pilot</TextLink>
                </div>
              </div>
            </div>
          </Section>
        );
      })}

      <Section tone="tint" id="use-cases" labelledBy="uc-title">
        <SectionHeader id="uc-title" eyebrow="Use cases" title="The jobs it is used for" />
        <ul className="mt-10 divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
          {useCases.map((u) => (
            <li key={u.name} className="grid gap-2 p-6 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-8">
              <div>
                <h3 className="text-lg font-semibold">{u.name}</h3>
                <p className="mt-1 text-[15px] leading-6 text-fg2">{u.body}</p>
              </div>
              <StatusBadge status={u.status} />
            </li>
          ))}
        </ul>
      </Section>

      <Section labelledBy="pilot-title">
        <SectionHeader id="pilot-title" eyebrow="Getting started" title="How a pilot works" />
        <ol className="mt-10 grid gap-6 md:grid-cols-3">
          {pilotSteps.map((s, i) => (
            <li key={s.title} className="border-t-2 border-brand pt-5">
              <p className="font-mono text-sm text-fg3">0{i + 1}</p>
              <h3 className="mt-1 text-lg font-semibold">{s.title}</h3>
              <p className="mt-2 text-[15px] leading-6 text-fg2">{s.body}</p>
            </li>
          ))}
        </ol>
      </Section>

      <CtaBand title="Your site, your zones" body="Send us a photo of the area and we will tell you, honestly, whether a camera can watch it well." />
    </>
  );
}
