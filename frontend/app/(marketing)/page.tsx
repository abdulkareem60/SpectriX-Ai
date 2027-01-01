// Home (Figma: "Home — desktop" 4:63, "Home — mobile" 7:338). Every claim here matches docs/status.md:
// built features are Early access, nothing is Available, CCTV is Planned.
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { BellRing, Camera, EyeOff, Monitor, PenLine, ShieldCheck, Smartphone, UserCheck, Video } from "lucide-react";
import LoopVideo from "@/components/marketing/LoopVideo";
import MediaNote from "@/components/marketing/MediaNote";
import {
  ButtonLink,
  CapabilityCard,
  CheckList,
  Container,
  CtaBand,
  Eyebrow,
  Faq,
  JsonLd,
  Section,
  SectionHeader,
  StatusBadge,
  TextLink,
} from "@/components/marketing/ui";
import { capabilities, industries, SITE_NAME, SITE_URL, pageMetadata } from "@/lib/marketing/site";

export const metadata: Metadata = pageMetadata({
  title: "SpectriX AI: restricted-zone alerts with snapshot evidence",
  description:
    "Draw the areas people must not enter. SpectriX AI detects a person crossing in, sends a phone alert with a snapshot and logs it for review. Early access pilots.",
  path: "/",
  absoluteTitle: true,
});

const faqs = [
  {
    q: "Does it work with our existing CCTV?",
    a: "Not yet. Today SpectriX AI takes video from phone and laptop cameras through the browser. Connecting RTSP and ONVIF cameras is planned; tell us your camera models and we will tell you when they are supported.",
  },
  {
    q: "Does SpectriX AI recognise faces or identify people?",
    a: "Not by default. It detects that a person is present and where they are in the picture. An optional face check for consenting, enrolled staff and contractors is in development and is tested only with test identities: in testing it recognised 1 of 6 entries by enrolled people. It never names someone it cannot match, never changes an alert, and does not read badges.",
  },
  {
    q: "Is video recorded?",
    a: "No video is archived. When a person enters a restricted zone, one snapshot is saved with the incident so an operator can check what happened.",
  },
  {
    q: "How accurate is it?",
    a: "We have not published accuracy figures yet. Each pilot starts with written pass criteria for your cameras and lighting, and we report results against them before anything goes live.",
  },
  {
    q: "What does it cost?",
    a: "Pricing is by quotation, based on the number of cameras and sites. Early access pilots are agreed case by case.",
  },
  {
    q: "How long is footage and incident data kept?",
    a: "Retention and deletion policies are being finalised and will be published before general release.",
  },
];

const steps = [
  {
    icon: PenLine,
    title: "Draw the zone",
    body: "Outline the area on a still from the camera: a forklift aisle, a machine guard, a stockroom door.",
  },
  {
    icon: UserCheck,
    title: "A person crosses in",
    body: "The detector tracks each person. An entry counts after three frames inside, so a passing shadow does not alert.",
  },
  {
    icon: BellRing,
    title: "You check the snapshot",
    body: "An alert reaches your phone with the camera, the zone, the time and one snapshot. A person decides what happens next.",
  },
];

const cameraRows: { icon: typeof Camera; name: string; how: string; status: "Early access" | "Planned" }[] = [
  { icon: Smartphone, name: "Phone camera", how: "Open a link in the phone's browser", status: "Early access" },
  { icon: Monitor, name: "Laptop webcam", how: "Open a link in Chrome or Edge", status: "Early access" },
  { icon: Video, name: "IP cameras (RTSP, ONVIF)", how: "Connect your existing CCTV", status: "Planned" },
];

const trust = [
  { icon: EyeOff, title: "No face recognition by default", body: "It finds people, not identities. An optional face check for enrolled staff is in development and tested only with test identities." },
  { icon: Camera, title: "No video archive", body: "One snapshot per alert is kept. Live video is analysed and not stored." },
  { icon: ShieldCheck, title: "Separated per browser profile", body: "Each monitoring setup keeps its own data; operators sign in to see records." },
  { icon: UserCheck, title: "A person decides", body: "Alerts say “possible event, needs review”. Nothing is acted on automatically." },
];

const homeCapabilities = ["person-detection", "restricted-zone-alerts", "people-counting", "loitering", "line-crossing", "camera-health"]
  .map((s) => capabilities.find((c) => c.slug === s)!)
  .filter(Boolean);

const software = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: SITE_NAME,
  url: SITE_URL,
  applicationCategory: "SecurityApplication",
  operatingSystem: "Web browser",
  description: "Restricted-zone alerts with snapshot evidence from phone and laptop cameras. Early access.",
};

const faqLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
};

// From design/website-v1/scripts/render_pexels.py: the zone rule first confirms an entry at frame 56 of 305 (25 fps);
// the clip fades out over its last 12 frames.
const HERO_FIRST_ENTRY_S = 2.24;
const HERO_LOOP_END_S = 11.7;

function Hero() {
  return (
    <section aria-labelledby="hero-title" className="bg-bg pb-16 pt-10 sm:pb-24 sm:pt-16">
      <Container className="grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div>
          <StatusBadge status="Early access" />
          <h1
            id="hero-title"
            className="mt-5 text-balance text-[38px] font-semibold leading-[44px] tracking-[-0.025em] sm:text-[52px] sm:leading-[58px]"
          >
            Know when someone enters an area they shouldn&apos;t, with the picture to prove it.
          </h1>
          <p className="mt-6 max-w-[560px] text-lg leading-[30px] text-fg2 sm:text-xl">
            Draw the zones that must stay clear. SpectriX AI watches the camera, and when a person walks in it sends an
            alert with a snapshot to whoever is on duty.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <ButtonLink href="/book-a-demo">Book a demo</ButtonLink>
            <ButtonLink href="/ai-capabilities#how-zone-alerts-work" variant="secondary">
              See how an alert is decided
            </ButtonLink>
          </div>
          <p className="mt-6 max-w-[520px] text-sm leading-[22px] text-fg3">
            Early access: supervised pilots with phone and laptop cameras. CCTV connection is planned.
          </p>
        </div>

        <div>
          <figure className="overflow-hidden rounded-xl bg-ink shadow-[var(--float)]">
            <div className="relative">
              <LoopVideo
                className="aspect-[4/5] sm:aspect-video"
                poster="/marketing/hero-poster.jpg"
                posterSmall="/marketing/hero-poster-mobile.jpg"
                label="A warehouse aisle filmed from above. A person walks into a zone marked on the floor and the box around them turns red."
                sources={[
                  { src: "/marketing/hero-mobile.mp4", type: "video/mp4", media: "(max-width: 639px)" },
                  { src: "/marketing/hero-1280.webm", type: "video/webm" },
                  { src: "/marketing/hero-1280.mp4", type: "video/mp4" },
                ]}
                overlayFrom={HERO_FIRST_ENTRY_S}
                overlayTo={HERO_LOOP_END_S}
                overlay={
                  <div className="absolute bottom-3 left-3 hidden max-w-[280px] rounded-lg bg-card/95 p-3 text-fg shadow-[var(--float)] sm:block">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-status-alert">
                      <span aria-hidden className="size-1.5 rounded-full bg-current" />
                      Possible event · needs review
                    </p>
                    <p className="mt-1 text-sm font-semibold">Person entered Forklift aisle</p>
                    <p className="mt-0.5 text-xs text-fg3">Aisle camera · snapshot saved</p>
                  </div>
                }
              />
              <MediaNote note="Real SpectriX detector output, run on licensed stock footage (Pexels). The zone was drawn for this demo; not a customer site." />
            </div>
          </figure>
        </div>
      </Container>
    </section>
  );
}

export default function Home() {
  return (
    <>
      <JsonLd data={software} />
      <JsonLd data={faqLd} />
      <Hero />

      <Section tone="card" id="how-it-works" labelledBy="how-title">
        <SectionHeader id="how-title" eyebrow="How it works" title="Three steps, each one you can check" />
        <ol className="mt-12 grid gap-6 md:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s.title} className="rounded-xl border border-line bg-bg p-6">
              <div className="flex items-center gap-3">
                <span className="flex size-10 items-center justify-center rounded-lg bg-brand-tint text-brand">
                  <s.icon aria-hidden size={20} />
                </span>
                <span className="font-mono text-sm text-fg3">0{i + 1}</span>
              </div>
              <h3 className="mt-5 text-lg font-semibold">{s.title}</h3>
              <p className="mt-2 text-[15px] leading-6 text-fg2">{s.body}</p>
            </li>
          ))}
        </ol>
        <div className="mt-8">
          <TextLink href="/platform">See the whole platform</TextLink>
        </div>
      </Section>

      <Section id="capabilities" labelledBy="cap-title">
        <SectionHeader
          id="cap-title"
          eyebrow="Capabilities"
          title="What it detects today, and what comes next"
          lede="Every capability carries its status. Early access means it works in supervised pilots; Planned means it is not built yet."
        />
        <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {homeCapabilities.map((c) => (
            <CapabilityCard key={c.slug} capability={c} />
          ))}
        </div>
        <div className="mt-8">
          <TextLink href="/ai-capabilities">All capabilities and statuses</TextLink>
        </div>
      </Section>

      <Section tone="card" id="industries" labelledBy="ind-title">
        <SectionHeader id="ind-title" eyebrow="Solutions" title="Built for sites with areas that must stay clear" />
        <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
          {industries.map((ind) => (
            <li key={ind.slug} className="relative">
              <Link href={`/solutions#${ind.slug}`} className="group block">
                <div className="relative aspect-[4/5] overflow-hidden rounded-xl bg-raised">
                  <Image
                    src={ind.media}
                    alt=""
                    fill
                    sizes="(min-width: 1024px) 250px, (min-width: 640px) 50vw, 100vw"
                    className="object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                </div>
                <h3 className="mt-4 font-semibold group-hover:text-brand">{ind.name}</h3>
                <p className="mt-1 text-sm leading-[22px] text-fg2">{ind.zones}</p>
              </Link>
              <MediaNote note="Illustrative scene, AI-generated with Google Flow. Not a customer site and not detector output." className="absolute right-2 top-2" />
            </li>
          ))}
        </ul>
      </Section>

      <Section id="cameras" labelledBy="cam-title">
        <div className="grid gap-12 lg:grid-cols-2">
          <SectionHeader
            id="cam-title"
            eyebrow="Cameras"
            title="Start with the cameras in your pocket"
            lede="A pilot runs on phones and laptops pointed at the area, so you can test a zone this week without touching your CCTV."
          />
          <div>
            <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
              {cameraRows.map((r) => (
                <li key={r.name} className="flex items-center gap-4 p-5">
                  <r.icon aria-hidden size={22} className="shrink-0 text-fg2" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{r.name}</p>
                    <p className="text-sm text-fg2">{r.how}</p>
                  </div>
                  <StatusBadge status={r.status} />
                </li>
              ))}
            </ul>
            <div className="mt-4">
              <TextLink href="/book-a-demo?interest=cctv">Join the CCTV list</TextLink>
            </div>
          </div>
        </div>
      </Section>

      <Section tone="ink" id="trust" labelledBy="trust-title">
        <SectionHeader id="trust-title" ink eyebrow="Privacy and control" title="Plain answers before you ask" />
        <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {trust.map((t) => (
            <li key={t.title} className="rounded-xl border border-ink-line bg-ink-raised p-6">
              <t.icon aria-hidden size={22} className="text-detect-person" />
              <h3 className="mt-4 font-semibold text-on-ink">{t.title}</h3>
              <p className="mt-2 text-[15px] leading-6 text-on-ink-muted">{t.body}</p>
            </li>
          ))}
        </ul>
        <p className="mt-8 max-w-[720px] text-sm leading-[22px] text-on-ink-muted">
          Retention and deletion policies are being finalised and will be published before general release.
        </p>
      </Section>

      <Section tone="card" labelledBy="pricing-title">
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-line bg-bg p-8">
            <Eyebrow>Pricing</Eyebrow>
            <h2 id="pricing-title" className="mt-4 text-2xl font-semibold tracking-[-0.01em]">Priced per site, by quotation</h2>
            <p className="mt-3 text-[15px] leading-6 text-fg2">
              Tell us how many cameras and zones you need. We quote after a short call, and pilots are agreed case by case.
            </p>
            <div className="mt-6">
              <TextLink href="/pricing">How pricing works</TextLink>
            </div>
          </div>
          <div className="rounded-xl border border-line bg-bg p-8">
            <Eyebrow>Founding pilots</Eyebrow>
            <h2 className="mt-4 text-2xl font-semibold tracking-[-0.01em]">We publish how we test, before we publish numbers</h2>
            <div className="mt-5" />
            <CheckList
              items={[
                "Written pass criteria agreed before the pilot starts",
                "Results reported against your cameras and lighting",
                "No accuracy figures published until a pilot has measured them",
              ]}
            />
          </div>
        </div>
      </Section>

      <Section id="faq" labelledBy="faq-title">
        <div className="grid gap-12 lg:grid-cols-[1fr_2fr]">
          <SectionHeader id="faq-title" eyebrow="FAQ" title="Questions buyers ask first" />
          <Faq items={faqs} />
        </div>
      </Section>

      <CtaBand />
    </>
  );
}
