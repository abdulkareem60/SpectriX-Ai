"use client";

import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { drawPeople } from "@/lib/overlayDraw";

/** One person: track id, x, y, width, height (fractions of the picture), confidence. */
type Box = [number, number, number, number, number, number];
interface Boxes {
  fps: number;
  frames: Box[][];
}

interface Props {
  /** File name in public/footage, without extension. */
  clip: string;
  label: string;
  /** Person boxes on the picture: thin in a tile, with a confidence label in the expanded view. */
  overlay?: "none" | "tile" | "expanded";
  controlClassName?: string;
}

/**
 * Prerecorded footage, looped without sound. Boxes are real results of the project's person detector, computed once
 * for each clip and stored beside it. Nothing here talks to the API: this can never raise an incident.
 * The video loads and plays only while it is on screen, and stays still when the device asks for reduced motion.
 */
export default function RecordedVideo({ clip, label, overlay = "none", controlClassName = "" }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false); // the viewer's own choice
  const [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(false);
  const [seen, setSeen] = useState(false);
  const [boxes, setBoxes] = useState<Boxes | null>(null);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    queueMicrotask(() => reduce.matches && setPaused(true));
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting);
      if (entry.isIntersecting) setSeen(true);
    }, { rootMargin: "120px" });
    observer.observe(video.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const v = video.current!;
    if (visible && !paused) void v.play().catch(() => undefined); // refused by the browser: the poster stays
    else v.pause();
    return () => v.pause(); // the router keeps left pages mounted but hidden
  }, [visible, paused, seen]);

  const wantBoxes = overlay !== "none" && seen;
  useEffect(() => {
    if (!wantBoxes) return;
    const controller = new AbortController();
    fetch(`/footage/${clip}.json`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: Boxes | null) => setBoxes(b))
      .catch(() => undefined); // footage without boxes is still fine to watch
    return () => controller.abort();
  }, [clip, wantBoxes]);

  useEffect(() => {
    const v = video.current!;
    const c = canvas.current;
    if (!c || !boxes || overlay === "none") return;
    const draw = () => {
      const { clientWidth: w, clientHeight: h } = c;
      if (!w || !v.videoWidth) return;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const scale = Math.max(w / v.videoWidth, h / v.videoHeight); // same as object-cover
      const [pw, ph] = [v.videoWidth * scale, v.videoHeight * scale];
      const [ox, oy] = [(w - pw) / 2, (h - ph) / 2];
      const people = at(boxes, v.currentTime).map(([, x, y, bw, bh, score]) => ({ x: ox + x * pw, y: oy + y * ph, w: bw * pw, h: bh * ph, score }));
      drawPeople(ctx, people, overlay === "expanded", w);
    };
    // Once per video frame where the browser can say when that is, otherwise once per screen refresh.
    let handle = 0;
    const perFrame = "requestVideoFrameCallback" in v;
    const next = () => {
      draw();
      handle = perFrame ? v.requestVideoFrameCallback(next) : requestAnimationFrame(next);
    };
    next();
    const resized = new ResizeObserver(draw); // keeps the boxes in place while paused, too
    resized.observe(c);
    return () => {
      if (perFrame) v.cancelVideoFrameCallback(handle);
      else cancelAnimationFrame(handle);
      resized.disconnect();
      c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
    };
  }, [boxes, overlay]);

  return (
    <>
      <video
        ref={video}
        src={seen ? `/footage/${clip}.mp4` : undefined}
        poster={`/footage/${clip}.jpg`}
        aria-label={label}
        muted
        loop
        playsInline
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        className="absolute inset-0 h-full w-full object-cover brightness-[.92] saturate-[.8]"
        data-testid="recorded-video"
      />
      {overlay !== "none" && <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />}
      {/* Moving pictures need a way to stop them (WCAG 2.2.2). */}
      <button
        type="button"
        onClick={() => setPaused(playing)}
        aria-label={`${playing ? "Pause" : "Play"} ${label}`}
        className={`absolute z-10 flex h-[30px] w-8 items-center justify-center rounded-[5px] bg-[#101923] text-[#e9eff6] transition-opacity after:absolute after:-inset-1 hover:bg-[#1b2a38] focus-visible:opacity-100 pointer-coarse:opacity-100 ${playing ? "opacity-0 group-hover:opacity-100" : ""} ${controlClassName}`}
      >
        {playing ? <Pause size={15} strokeWidth={1.7} /> : <Play size={15} strokeWidth={1.7} />}
      </button>
    </>
  );
}

/** Boxes at a moment of the clip, blended between two analysed frames so they move as smoothly as the video. */
function at({ fps, frames }: Boxes, time: number): Box[] {
  const f = time * fps;
  const i = Math.min(frames.length - 1, Math.floor(f));
  const next = frames[i + 1];
  if (!next) return frames[i] ?? [];
  const t = f - i;
  return frames[i].map((a) => {
    const b = next.find((n) => n[0] === a[0]);
    return b ? (a.map((v, k) => (k === 0 || k === 5 ? v : v + (b[k] - v) * t)) as Box) : a;
  });
}
