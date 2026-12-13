"use client";

import type { Ref } from "react";
import { Maximize } from "lucide-react";

export type Tone = "ok" | "accent" | "warn" | "danger" | "muted";

/** What a camera tile is showing, reported to the dashboard for its counts and filters. */
export type FeedState = "connecting" | "live" | "preview" | "stale" | "waiting" | "offline" | "sample";

const TEXT: Record<Tone, string> = { ok: "text-ui-ok", accent: "text-ui-accent", warn: "text-ui-warn", danger: "text-ui-danger", muted: "text-ui-muted" };

/** Options every real camera tile takes from the dashboard. */
export interface FeedViewProps {
  code: string;
  expanded?: boolean;
  onExpand?: () => void;
  onState?: (state: FeedState) => void;
  mediaRef?: Ref<HTMLDivElement>;
}

interface FeedCardProps extends Omit<FeedViewProps, "onState"> {
  name: string;
  badge: { text: string; tone: Tone };
  /** Right side of the footer: controls or a short note. */
  aside?: React.ReactNode;
  meta: React.ReactNode;
  metaTone?: Tone;
  /** Warning over the lower part of the picture. */
  notice?: React.ReactNode;
  /** Quiet remark in the corner of the picture. */
  hint?: React.ReactNode;
  /** Shown top right on the picture in the expanded view. */
  stamp?: string | null;
  testId?: string;
  dataState?: string;
  badgeTestId?: string;
  nameTestId?: string;
  children: React.ReactNode;
}

/**
 * Frame around a camera picture. The picture element stays in the same place in the tree for the grid and the
 * expanded view, so a live video keeps playing when an operator opens it.
 */
export default function FeedCard({ mediaRef, ...p }: FeedCardProps) {
  const border = p.badge.tone === "warn" && p.dataState === "stale" ? "border-ui-warn-line" : p.badge.tone === "danger" ? "border-ui-danger-line" : "border-ui-line";
  return (
    <article
      aria-label={`${p.name}: ${p.badge.text}`}
      data-testid={p.testId}
      data-state={p.dataState}
      className={p.expanded ? "overflow-hidden rounded-lg bg-ui-panel" : `flex flex-col overflow-hidden rounded-[10px] border bg-ui-panel ${border}`}
    >
      <div ref={mediaRef} className={`relative overflow-hidden bg-[#18232d] ${p.expanded ? "aspect-[980/612]" : "aspect-video"}`}>
        {p.children}
        {/* Labels on the picture keep the dark colours in both themes. */}
        <div className="dark contents">
          <span
            data-testid={p.badgeTestId}
            className={`absolute left-3 top-3 z-10 flex h-6 items-center gap-1.5 rounded bg-[#0b131d] px-[9px] text-[10px] font-semibold uppercase ${TEXT[p.badge.tone]}`}
          >
            {p.expanded && <span className="size-2 rounded-full bg-current" />}
            {p.badge.text}
          </span>
          {p.onExpand && !p.expanded && (
            <button
              type="button"
              onClick={p.onExpand}
              aria-label={`Expand ${p.name}`}
              className="absolute right-3 top-2.5 z-10 flex h-[30px] w-8 items-center justify-center rounded-[5px] bg-[#101923] text-ui-text transition-colors after:absolute after:-inset-2 hover:bg-ui-control"
            >
              <Maximize size={18} strokeWidth={1.7} />
            </button>
          )}
          {p.expanded && p.stamp && (
            <span className="absolute right-4 top-3 z-10 hidden h-7 items-center rounded bg-[#0b131d] px-3 text-xs font-medium tabular-nums text-ui-text sm:flex">{p.stamp}</span>
          )}
          {p.expanded && (
            <span className="absolute bottom-4 left-4 z-10 flex h-[26px] items-center rounded bg-[#0b131d] px-2.5 text-[11px] font-medium text-ui-text">
              {p.code} · {p.name}
            </span>
          )}
          {p.hint && (
            <span className={`absolute z-10 rounded bg-[#0b131d]/80 px-2 py-1 text-[10px] leading-3 text-ui-muted ${p.expanded ? "bottom-4 right-4" : "bottom-2 left-2"}`}>{p.hint}</span>
          )}
          {p.notice && (
            <div className={`absolute inset-x-3 z-10 flex justify-center ${p.expanded ? "bottom-14" : "bottom-6"}`}>
              <div className="max-w-full rounded-[5px] bg-ui-warn-bg px-3 py-2 text-center text-[11px] font-medium leading-4 text-ui-warn">{p.notice}</div>
            </div>
          )}
        </div>
      </div>

      {p.expanded ? (
        <div className="flex min-h-14 flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 text-[11px] text-ui-muted">
          <span className={`flex items-center gap-1.5 text-xs font-medium ${TEXT[p.badge.tone]}`}>
            <span className="size-2 rounded-full bg-current" />
            <span className="capitalize">{p.badge.text.toLowerCase()}</span>
          </span>
          {p.meta}
          {p.aside && <span className="ml-auto">{p.aside}</span>}
        </div>
      ) : (
        <div className="px-3.5 pb-2.5 pt-2.5">
          <div className="flex min-h-[18px] items-center gap-3.5">
            <span className="shrink-0 text-[10px] font-medium text-ui-dim">{p.code}</span>
            <h3 className="truncate text-sm font-semibold leading-[17px]" data-testid={p.nameTestId}>{p.name}</h3>
            {p.aside && <span className="ml-auto shrink-0 text-[11px] text-ui-muted">{p.aside}</span>}
          </div>
          <div className={`mt-2 flex flex-wrap gap-x-1.5 text-[10px] leading-3 ${TEXT[p.metaTone ?? "muted"]}`}>{p.meta}</div>
        </div>
      )}
    </article>
  );
}

/** Centred icon and text for a tile that has no picture to show. */
export function FeedMessage({ icon, title, body }: { icon: React.ReactNode; title: string; body?: React.ReactNode }) {
  return (
    <div className="dark contents">
      <div className="absolute inset-0 flex flex-col items-center justify-center px-6 pt-4 text-center text-ui-muted">
        {icon}
        <p className="mt-2 text-[13px] font-medium">{title}</p>
        {body && <p className="mt-1.5 max-w-sm break-words text-[11px] leading-4 text-ui-dim">{body}</p>}
      </div>
    </div>
  );
}
