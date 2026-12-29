"use client";

import type { Ref } from "react";
import { Maximize } from "lucide-react";
import type { CameraInfo } from "@/lib/cameras";

export type Tone = "ok" | "accent" | "warn" | "danger" | "muted";

/** What a camera tile is showing, reported to the dashboard for its counts and filters. */
export type FeedState = "connecting" | "live" | "preview" | "stale" | "offline" | "recorded";

const TEXT: Record<Tone, string> = { ok: "text-ui-ok", accent: "text-ui-accent", warn: "text-ui-warn", danger: "text-ui-danger", muted: "text-ui-muted" };

/** Options every camera tile takes from the dashboard. */
export interface FeedViewProps {
  camera: CameraInfo;
  expanded?: boolean;
  /** One large tile instead of the grid. */
  focus?: boolean;
  onExpand?: () => void;
  onState?: (state: FeedState) => void;
  /** Button at the bottom right of a tile. */
  action?: React.ReactNode;
  mediaRef?: Ref<HTMLDivElement>;
}

interface FeedCardProps extends Omit<FeedViewProps, "onState"> {
  badge: { text: string; tone: Tone };
  /** Second line of the tile, or the middle of the bar under the expanded picture. */
  meta: React.ReactNode;
  /** Right side of the bar under the expanded picture. */
  aside?: React.ReactNode;
  /** Warning over the lower part of the picture. */
  notice?: React.ReactNode;
  /** Red tag at the bottom left of a tile. */
  alert?: string | null;
  /** Shown top right on the picture in the expanded view. */
  stamp?: string | null;
  testId?: string;
  dataState?: string;
  badgeTestId?: string;
  children: React.ReactNode;
}

/**
 * Frame around a camera picture. The picture element stays in the same place in the tree for the grid and the
 * expanded view, so a live video keeps playing when an operator opens it.
 */
export default function FeedCard({ mediaRef, camera, ...p }: FeedCardProps) {
  const tone = p.badge.tone;
  const border = tone === "warn" ? "border-ui-warn-line" : tone === "danger" ? "border-ui-danger-line" : "border-ui-line";
  return (
    <article
      aria-label={`${camera.name}: ${p.badge.text}`}
      data-testid={p.testId}
      data-state={p.dataState}
      className={`group ${p.expanded ? "w-full max-w-[max(22rem,calc((100dvh-19rem)*1.6))]" : `flex flex-col overflow-hidden rounded-[10px] border bg-ui-panel ${border}`}`}
    >
      <div
        ref={mediaRef}
        className={`relative overflow-hidden bg-[#18232d] ${p.expanded ? "aspect-video rounded-t-[10px] sm:aspect-[980/612]" : p.focus ? "aspect-video" : "aspect-video sm:aspect-[2/1]"}`}
      >
        {p.children}
        {/* Labels on the picture keep the dark colours in both themes. */}
        <div className="dark contents">
          <span
            data-testid={p.badgeTestId}
            className={`absolute z-10 flex items-center rounded text-[11px] font-semibold uppercase ${TEXT[tone]} ${
              p.expanded ? `left-4 top-4 h-[27px] gap-[5px] px-2.5 ${tone === "ok" ? "bg-ui-ok-bg" : "bg-[#0d1721]"}` : "left-3 top-3 h-6 min-w-[70px] bg-[#0b131d] px-[9px]"
            }`}
          >
            {p.expanded && <span className="size-2 rounded-full bg-current" />}
            {p.badge.text}
          </span>
          {p.onExpand && !p.expanded && (
            <button
              type="button"
              onClick={p.onExpand}
              aria-label={`Expand ${camera.name}`}
              className="absolute right-3 top-2.5 z-10 flex h-[30px] w-8 items-center justify-center rounded-[5px] bg-[#101923] text-ui-text transition-colors after:absolute after:-inset-2 hover:bg-ui-control"
            >
              <Maximize size={18} strokeWidth={1.7} />
            </button>
          )}
          {p.expanded && p.stamp && (
            <span className="absolute right-4 top-4 z-10 hidden h-[27px] items-center whitespace-pre rounded bg-[#0d1721] px-[11px] text-xs font-medium tabular-nums text-ui-text sm:flex">{p.stamp}</span>
          )}
          {p.expanded && (
            <span className="absolute bottom-4 left-4 z-10 flex h-[26px] items-center whitespace-pre rounded bg-[#0d1721] px-2.5 text-[11px] font-medium uppercase text-ui-text">
              {camera.code}  ·  {camera.name}
            </span>
          )}
          {p.alert && !p.expanded && (
            <span className="absolute bottom-3 left-3 z-10 flex h-[26px] min-w-[153px] items-center rounded bg-[#442b31] px-[9px] text-[11px] font-medium text-ui-danger-text" data-testid="zone-entry-tag">
              {p.alert}
            </span>
          )}
          {p.action && !p.expanded && <div className="absolute bottom-3 right-3 z-10">{p.action}</div>}
          {p.notice && (
            <div className={`absolute inset-x-3 z-10 flex justify-center ${p.expanded || p.action ? "bottom-14" : "bottom-6"}`}>
              <div className="max-w-full rounded-[5px] bg-ui-warn-bg px-3 py-2 text-center text-xs font-medium leading-4 text-ui-warn">{p.notice}</div>
            </div>
          )}
        </div>
      </div>

      {p.expanded ? (
        <div className="flex min-h-14 flex-wrap items-center gap-x-[38px] gap-y-2 rounded-b-lg bg-ui-panel px-5 py-3 text-xs text-ui-muted">
          <span className={`flex items-center gap-[5px] text-xs font-medium ${TEXT[tone]}`}>
            <span className="size-2 rounded-full bg-current" />
            <span className="capitalize">{p.badge.text.toLowerCase()}</span>
          </span>
          {p.meta}
          {p.aside && <span className="ml-auto">{p.aside}</span>}
        </div>
      ) : (
        <div className="px-[13px] pb-3 pt-[10px]">
          <div className="flex items-center gap-3.5">
            <span className="shrink-0 text-[11px] font-medium text-ui-dim">{camera.code}</span>
            <h3 className="truncate text-sm font-semibold leading-[17px]">{camera.name}</h3>
            <span className="ml-auto max-w-[40%] shrink-0 truncate pt-0.5 text-right text-xs leading-4 text-ui-muted">{camera.area}</span>
          </div>
          <div className={`mt-2 flex min-h-4 flex-wrap items-center gap-x-1.5 text-[11px] leading-[14px] ${TEXT[tone]}`}>{p.meta}</div>
        </div>
      )}
    </article>
  );
}

/** Centred icon and text for a tile that has no picture to show. */
export function FeedMessage({ icon, title, body, action }: { icon: React.ReactNode; title: string; body?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="dark contents">
      <div className="absolute inset-0 flex flex-col items-center justify-center px-6 pt-3 text-center text-ui-muted" role="status">
        {icon}
        <p className="mt-[7px] text-[13px] font-medium leading-4">{title}</p>
        {body && <p className="mt-2 max-w-sm text-xs leading-4 text-ui-dim">{body}</p>}
        {action && <div className="mt-2.5">{action}</div>}
      </div>
    </div>
  );
}
