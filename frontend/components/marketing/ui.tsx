// Building blocks of the public website. Server components; the Figma "SpectriX AI — Website v1" components
// (Button, Status badge, Section header, Footage frame, Capability card, FAQ row, CTA band) map onto these.
import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import type { Capability, Status } from "@/lib/marketing/site";

export function Container({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1376px] px-5 sm:px-8 ${className}`}>{children}</div>;
}

type Tone = "page" | "card" | "raised" | "ink" | "tint";
const toneClass: Record<Tone, string> = {
  page: "bg-bg",
  card: "bg-card",
  raised: "bg-raised",
  ink: "bg-ink text-on-ink",
  tint: "bg-brand-tint",
};

export function Section({
  children,
  tone = "page",
  id,
  className = "",
  labelledBy,
}: {
  children: React.ReactNode;
  tone?: Tone;
  id?: string;
  className?: string;
  labelledBy?: string;
}) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={`${toneClass[tone]} scroll-mt-20 py-16 sm:py-24 ${className}`}>
      <Container>{children}</Container>
    </section>
  );
}

export function Eyebrow({ children, ink = false }: { children: React.ReactNode; ink?: boolean }) {
  return (
    <p className={`text-[13px] font-semibold uppercase tracking-[0.06em] ${ink ? "text-detect-person" : "text-brand"}`}>{children}</p>
  );
}

export function SectionHeader({
  eyebrow,
  title,
  lede,
  id,
  ink = false,
  center = false,
  as: H = "h2",
}: {
  eyebrow?: string;
  title: string;
  lede?: string;
  id?: string;
  ink?: boolean;
  center?: boolean;
  as?: "h1" | "h2";
}) {
  return (
    <div className={`max-w-[720px] ${center ? "mx-auto text-center" : ""}`}>
      {eyebrow && <Eyebrow ink={ink}>{eyebrow}</Eyebrow>}
      <H
        id={id}
        className={`mt-4 text-balance font-semibold tracking-[-0.02em] ${
          H === "h1" ? "text-[36px] leading-[42px] sm:text-[48px] sm:leading-[54px]" : "text-[28px] leading-[34px] sm:text-[36px] sm:leading-[42px]"
        } ${ink ? "text-on-ink" : "text-fg"}`}
      >
        {title}
      </H>
      {lede && <p className={`mt-4 text-lg leading-[30px] sm:text-xl ${ink ? "text-on-ink-muted" : "text-fg2"}`}>{lede}</p>}
    </div>
  );
}

type Variant = "primary" | "secondary" | "ghost" | "onInk";
const variantClass: Record<Variant, string> = {
  primary: "bg-brand text-white hover:bg-brand-hover",
  secondary: "border border-line-strong bg-card text-fg hover:border-fg3",
  ghost: "text-fg hover:bg-raised",
  onInk: "bg-white text-fg hover:bg-raised",
};

export function ButtonLink({
  href,
  children,
  variant = "primary",
  size = "md",
  className = "",
}: {
  href: string;
  children: React.ReactNode;
  variant?: Variant;
  size?: "md" | "sm";
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-colors duration-150 ${
        size === "md" ? "h-12 px-6 text-[15px]" : "h-10 px-4 text-sm"
      } ${variantClass[variant]} ${className}`}
    >
      {children}
    </Link>
  );
}

export function TextLink({ href, children, ink = false }: { href: string; children: React.ReactNode; ink?: boolean }) {
  return (
    <Link
      href={href}
      className={`group inline-flex min-h-11 items-center gap-1.5 text-sm font-medium ${ink ? "text-detect-person" : "text-brand"}`}
    >
      <span className="underline-offset-4 group-hover:underline">{children}</span>
      <ArrowRight aria-hidden size={16} className="transition-transform duration-150 group-hover:translate-x-0.5" />
    </Link>
  );
}

const statusClass: Record<Status, string> = {
  Available: "bg-brand-tint text-brand",
  "Early access": "bg-status-early-bg text-status-early",
  "In development": "bg-status-dev-bg text-status-dev",
  Planned: "bg-status-planned-bg text-status-planned",
};

export function StatusBadge({ status }: { status: Status }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-medium leading-4 ${statusClass[status]}`}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {status}
    </span>
  );
}

/** A picture from a camera, always with a caption that says what it is. */
export function FootageFrame({
  src,
  alt,
  caption,
  source,
  ratio = "aspect-video",
  priority = false,
  sizes = "(min-width: 1024px) 50vw, 100vw",
  className = "",
}: {
  src: string;
  alt: string;
  caption: string;
  source?: string;
  ratio?: string;
  priority?: boolean;
  sizes?: string;
  className?: string;
}) {
  return (
    <figure className={`overflow-hidden rounded-xl bg-ink ${className}`}>
      <div className={`relative ${ratio}`}>
        <Image src={src} alt={alt} fill sizes={sizes} priority={priority} className="object-cover" />
      </div>
      <figcaption className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3 text-xs font-medium text-on-ink">
        <span>{caption}</span>
        {source && <span className="text-on-ink-muted">{source}</span>}
      </figcaption>
    </figure>
  );
}

export function CapabilityCard({ capability, headingLevel = "h3" }: { capability: Capability; headingLevel?: "h3" | "h4" }) {
  const H = headingLevel;
  const planned = capability.status !== "Early access" && capability.status !== "Available";
  return (
    <article className="flex h-full flex-col overflow-hidden rounded-xl border border-line bg-card">
      {capability.media && (
        <div className="relative aspect-video bg-ink">
          <Image
            src={capability.media}
            alt={`${capability.name}: real detector output on licensed footage`}
            fill
            sizes="(min-width: 1024px) 400px, (min-width: 640px) 50vw, 100vw"
            className="object-cover"
          />
        </div>
      )}
      <div className="flex flex-1 flex-col gap-3 p-6">
        <div>
          <StatusBadge status={capability.status} />
        </div>
        <H className="text-lg font-semibold leading-[26px] tracking-[-0.01em]">{capability.name}</H>
        <p className="text-sm leading-[22px] text-fg2">{capability.summary}</p>
        <div className="mt-auto pt-1">
          {planned ? (
            <TextLink href="/book-a-demo?interest=roadmap">Tell us you need it</TextLink>
          ) : (
            <TextLink href={`/ai-capabilities#${capability.slug}`}>How it works</TextLink>
          )}
        </div>
      </div>
    </article>
  );
}

export function CheckList({ items, ink = false }: { items: string[]; ink?: boolean }) {
  return (
    <ul className="grid gap-3">
      {items.map((t) => (
        <li key={t} className="flex gap-3 text-[15px] leading-6">
          <Check aria-hidden size={18} className={`mt-0.5 shrink-0 ${ink ? "text-detect-person" : "text-brand"}`} />
          <span className={ink ? "text-on-ink" : "text-fg"}>{t}</span>
        </li>
      ))}
    </ul>
  );
}

export function Faq({ items }: { items: { q: string; a: string }[] }) {
  return (
    <div className="divide-y divide-line border-y border-line">
      {items.map((f) => (
        <details key={f.q} className="group py-5 [&_summary::-webkit-details-marker]:hidden">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-6 text-lg font-semibold leading-[26px]">
            <span>{f.q}</span>
            <span aria-hidden className="relative size-5 shrink-0">
              <span className="absolute left-0 top-[9px] h-0.5 w-5 rounded bg-fg2" />
              <span className="absolute left-[9px] top-0 h-5 w-0.5 rounded bg-fg2 transition-transform duration-150 group-open:scale-y-0" />
            </span>
          </summary>
          <p className="mt-3 max-w-[720px] text-base leading-[26px] text-fg2">{f.a}</p>
        </details>
      ))}
    </div>
  );
}

export function CtaBand({
  title = "See it on your own site",
  body = "A 30-minute demo with your camera layout. If it fits, we agree a supervised pilot with written pass criteria.",
  primary = { href: "/book-a-demo", label: "Book a demo" },
  secondary = { href: "/ai-capabilities#how-zone-alerts-work", label: "See how an alert is decided" },
}: {
  title?: string;
  body?: string;
  primary?: { href: string; label: string };
  secondary?: { href: string; label: string };
}) {
  return (
    <section aria-labelledby="cta-title" className="bg-bg pb-16 sm:pb-24">
      <Container>
        <div className="rounded-xl bg-ink px-6 py-12 sm:px-16 sm:py-16">
          <h2 id="cta-title" className="max-w-[800px] text-[28px] font-semibold leading-[34px] tracking-[-0.02em] text-on-ink sm:text-[36px] sm:leading-[42px]">
            {title}
          </h2>
          <p className="mt-5 max-w-[720px] text-lg leading-[30px] text-on-ink-muted">{body}</p>
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
            <ButtonLink href={primary.href} variant="onInk" className="max-sm:w-full">
              {primary.label}
            </ButtonLink>
            <TextLink href={secondary.href} ink>
              {secondary.label}
            </TextLink>
          </div>
        </div>
      </Container>
    </section>
  );
}

export function JsonLd({ data }: { data: object }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}
