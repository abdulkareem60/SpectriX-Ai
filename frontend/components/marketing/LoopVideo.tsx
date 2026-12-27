"use client";

// Muted looping clip with a visible pause control (WCAG 2.2.2). Autoplays only when the visitor has not asked for
// reduced motion and the clip is on screen; otherwise the poster shows until they press play.
import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";

export type VideoSource = { src: string; type: string; media?: string };

export default function LoopVideo({
  sources,
  poster,
  posterSmall,
  label,
  className = "",
  overlay,
  overlayFrom = 0,
  overlayTo = Infinity,
}: {
  sources: VideoSource[];
  poster: string;
  /** Poster for screens under 640 px, matching the portrait crop served there. */
  posterSmall?: string;
  label: string;
  className?: string;
  /** Shown over the video between overlayFrom and overlayTo seconds, and over the poster before playback. */
  overlay?: React.ReactNode;
  overlayFrom?: number;
  overlayTo?: number;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [showOverlay, setShowOverlay] = useState(true);
  const userPaused = useRef(false);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (posterSmall && window.matchMedia("(max-width: 639px)").matches) v.poster = posterSmall;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (reduce || saveData) userPaused.current = true;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting && !userPaused.current) v.play().catch(() => setPlaying(false));
        else if (!e.isIntersecting) v.pause();
      },
      { threshold: 0.25 },
    );
    io.observe(v);
    return () => io.disconnect();
  }, [posterSmall]);

  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) {
      userPaused.current = false;
      v.play().catch(() => undefined);
    } else {
      userPaused.current = true;
      v.pause();
    }
  };

  return (
    <div className={`relative ${className}`}>
      <video
        ref={ref}
        muted
        loop
        playsInline
        preload="metadata"
        poster={poster}
        aria-label={label}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setShowOverlay(t >= overlayFrom && t < overlayTo);
        }}
        className="absolute inset-0 size-full object-cover"
      >
        {sources.map((s) => (
          <source key={s.src} src={s.src} type={s.type} media={s.media} />
        ))}
      </video>
      {overlay && (
        <div
          aria-hidden={!showOverlay}
          className={`pointer-events-none absolute inset-0 transition-[opacity,transform] duration-[240ms] ease-out ${
            showOverlay ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0"
          }`}
        >
          {overlay}
        </div>
      )}
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? "Pause video" : "Play video"}
        className="absolute bottom-3 right-3 flex size-11 items-center justify-center rounded-full bg-ink/80 text-on-ink backdrop-blur transition-colors hover:bg-ink"
      >
        {playing ? <Pause size={18} aria-hidden /> : <Play size={18} aria-hidden />}
      </button>
    </div>
  );
}
