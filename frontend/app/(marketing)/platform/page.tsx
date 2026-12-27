// Platform (Figma: "Platform — desktop" 8:495, "Platform — mobile" 9:668).
import type { Metadata } from "next";
import Image from "next/image";
import { ArrowRight, BellRing, FileSpreadsheet, LayoutGrid, ListChecks, PenLine } from "lucide-react";
import MediaNote from "@/components/marketing/MediaNote";
import { CheckList, Container, CtaBand, Section, SectionHeader, StatusBadge, TextLink, ButtonLink } from "@/components/marketing/ui";
import { pageMetadata, type Status } from "@/lib/marketing/site";

export const metadata: Metadata = pageMetadata({
  title: "Platform: live view, zone editor, incidents and alerts",
  description:
    "How SpectriX AI works end to end: browser cameras, cloud GPU detection, a restricted-zone rule, incident records with snapshots, phone alerts and PDF or Excel reports.",
  path: "/platform",
});

const modules: { icon: typeof LayoutGrid; name: string; status: Status; body: string }[] = [
  { icon: LayoutGrid, name: "Live view", status: "Early access", body: "Up to four camera tiles, each showing whether its restricted zone is clear or occupied." },
  { icon: PenLine, name: "Zone editor", status: "Early access", body: "Draw a zone on a still from the camera. Changes reach the detector without restarting the session." },
  { icon: ListChecks, name: "Incidents", status: "Early access", body: "Every entry as a record: camera, zone, time and snapshot, newest first, ready for review." },
  { icon: BellRing, name: "Phone alerts", status: "Early access", body: "Web Push notifications to the operator on duty. Not yet tested across every phone and browser." },
  { icon: FileSpreadsheet, name: "Reports", status: "Early access", body: "Export incidents for a date range as PDF or Excel for shift handovers and audits." },
];

const pipeline = [
  { name: "Camera", note: "Phone or laptop browser" },
  { name: "Secure relay", note: "WebRTC (LiveKit)" },
  { name: "Detection", note: "YOLO26s + ByteTrack on a cloud GPU" },
  { name: "Zone rule", note: "Body centre inside the zone, 3 frames" },
  { name: "Record", note: "Incident + one snapshot" },
  { name: "You", note: "Phone alert, console review" },
];

const limits = [
  { value: "4", label: "cameras per live session" },
  { value: "60 min", label: "per session, then start a new one" },
  { value: "2 min", label: "without a camera ends the session" },
  { value: "3 h", label: "of shared GPU time per day in early access" },
  { value: "0", label: "minutes of video archived" },
];

const roadmap: { name: string; status: Status }[] = [
  { name: "Team response: assign and close incidents", status: "In development" },
  { name: "IP cameras over RTSP and ONVIF", status: "Planned" },
  { name: "Loitering and line crossing", status: "Planned" },
  { name: "Occupancy limits and camera health", status: "Planned" },
];

export default function PlatformPage() {
  return (
    <>
      <section aria-labelledby="platform-title" className="bg-bg pb-16 pt-12 sm:pb-24 sm:pt-20">
        <Container className="grid items-center gap-12 lg:grid-cols-2">
          <div>
            <StatusBadge status="Early access" />
            <SectionHeader
              as="h1"
              id="platform-title"
              title="One console for zones, alerts and the evidence behind them"
              lede="Cameras stream to a cloud GPU, a simple rule decides when a person has entered a zone, and every decision leaves a record you can check."
            />
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <ButtonLink href="/book-a-demo">Book a demo</ButtonLink>
              <ButtonLink href="#how-it-runs" variant="secondary">
                What runs where
              </ButtonLink>
            </div>
          </div>
          <ConsoleSample />
        </Container>
      </section>

      <Section tone="card" labelledBy="modules-title">
        <SectionHeader id="modules-title" eyebrow="Modules" title="Five parts, one job: keep restricted areas clear" />
        <ul className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {modules.map((m) => (
            <li key={m.name} className="rounded-xl border border-line bg-bg p-6">
              <div className="flex items-center justify-between">
                <m.icon aria-hidden size={22} className="text-brand" />
                <StatusBadge status={m.status} />
              </div>
              <h3 className="mt-5 text-lg font-semibold">{m.name}</h3>
              <p className="mt-2 text-[15px] leading-6 text-fg2">{m.body}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="how-it-runs" labelledBy="run-title">
        <SectionHeader
          id="run-title"
          eyebrow="Architecture"
          title="What runs where"
          lede="Nothing is installed at your site for a pilot. Video goes from the browser to the detector and is not stored."
        />
        <ol className="mt-12 grid gap-3 md:grid-cols-6">
          {pipeline.map((p, i) => (
            <li key={p.name} className="relative flex items-center gap-3 md:block">
              <div className="flex-1 rounded-xl border border-line bg-card p-4 md:h-full">
                <p className="font-mono text-xs text-fg3">0{i + 1}</p>
                <p className="mt-1 font-semibold">{p.name}</p>
                <p className="mt-1 text-sm leading-5 text-fg2">{p.note}</p>
              </div>
              {i < pipeline.length - 1 && (
                <ArrowRight aria-hidden size={18} className="hidden shrink-0 text-fg3 md:absolute md:-right-[15px] md:top-1/2 md:z-10 md:block md:-translate-y-1/2" />
              )}
            </li>
          ))}
        </ol>
      </Section>

      <Section tone="ink" labelledBy="limits-title">
        <SectionHeader
          id="limits-title"
          ink
          eyebrow="Early access limits"
          title="The limits, stated up front"
          lede="These are the limits of the current pilot setup, not of the product's design. They will change as capacity grows."
        />
        <dl className="mt-12 grid grid-cols-2 gap-6 md:grid-cols-5">
          {limits.map((l) => (
            <div key={l.label} className="border-t border-ink-line pt-4">
              <dt className="sr-only">{l.label}</dt>
              <dd className="text-[36px] font-semibold leading-[42px] tracking-[-0.02em] text-on-ink">{l.value}</dd>
              <dd className="mt-1 text-sm leading-[22px] text-on-ink-muted">{l.label}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section tone="card" labelledBy="roadmap-title">
        <div className="grid gap-12 lg:grid-cols-2">
          <div>
            <SectionHeader id="roadmap-title" eyebrow="Roadmap" title="What we are building next" />
            <ul className="mt-8 divide-y divide-line border-y border-line">
              {roadmap.map((r) => (
                <li key={r.name} className="flex items-center justify-between gap-4 py-4">
                  <span className="font-medium">{r.name}</span>
                  <StatusBadge status={r.status} />
                </li>
              ))}
            </ul>
            <div className="mt-4">
              <TextLink href="/book-a-demo?interest=roadmap">Tell us what you need first</TextLink>
            </div>
          </div>
          <div className="rounded-xl border border-line bg-bg p-8">
            <h2 className="text-2xl font-semibold tracking-[-0.01em]">Included, whatever you choose</h2>
            <div className="mt-6">
              <CheckList
                items={[
                  "Operator accounts with sign-in",
                  "One snapshot saved with every incident",
                  "Zone changes applied without restarting",
                  "PDF and Excel incident exports",
                  "No face recognition by default, no video archive",
                  "Written pass criteria for every pilot",
                ]}
              />
            </div>
          </div>
        </div>
      </Section>

      <CtaBand />
    </>
  );
}

/** A rendition of the live view with sample labels; the info note says what the pictures are. */
function ConsoleSample() {
  const tiles = [
    { name: "Aisle camera", zone: "Forklift aisle", state: "Occupied", alert: true, img: "/marketing/tile-1.jpg" },
    { name: "Racking, bay 2", zone: "No zone set", state: "3 people", alert: false, img: "/marketing/tile-2.jpg" },
    { name: "Dispatch floor", zone: "No zone set", state: "3 people", alert: false, img: "/marketing/tile-3.jpg" },
    { name: "Workshop", zone: "No zone set", state: "watching", alert: false, img: "/marketing/tile-4.jpg" },
  ];
  return (
    <figure className="overflow-hidden rounded-xl bg-ink p-3 shadow-[var(--float)]">
      <div className="flex items-center justify-between px-1 pb-3 text-xs text-on-ink-muted">
        <span className="font-medium text-on-ink">Live view</span>
        <span className="flex items-center gap-2">
          4 cameras
          <MediaNote
            className="relative"
            note="Console layout with sample labels. Pictures: real SpectriX detector output on licensed stock footage, not a customer site."
          />
        </span>
      </div>
      <ul className="grid grid-cols-2 gap-2">
        {tiles.map((t) => (
          <li key={t.name} className={`rounded-lg border p-3 ${t.alert ? "border-detect-alert/70 bg-[#2a1416]" : "border-ink-line bg-ink-raised"}`}>
            <div className="relative aspect-video overflow-hidden rounded bg-[#1b2633]">
              <Image src={t.img} alt="" fill sizes="(min-width: 1024px) 300px, 50vw" className="object-cover" />
            </div>
            <p className="mt-2 truncate text-sm font-medium text-on-ink">{t.name}</p>
            <p className={`truncate text-xs ${t.alert ? "text-detect-alert" : "text-on-ink-muted"}`}>
              {t.zone}: {t.state}
            </p>
          </li>
        ))}
      </ul>
    </figure>
  );
}
