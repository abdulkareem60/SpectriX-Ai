"use client";

// Small "i" control on a picture or clip that says what it is (real detector output, illustrative AI footage),
// instead of a visible caption under every asset. Shows on hover, keyboard focus or tap; Escape hides it
// (WCAG 1.4.13). The full note is also the button's accessible name, so screen readers get it without opening.
import { useState } from "react";
import { Info } from "lucide-react";

export default function MediaNote({ note, className = "absolute right-3 top-3" }: { note: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span
      className={`z-10 ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={`About this media: ${note}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        className="flex size-8 items-center justify-center rounded-full bg-ink/60 text-on-ink backdrop-blur transition-colors hover:bg-ink/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
      >
        <Info aria-hidden className="size-4" strokeWidth={2} />
      </button>
      <span
        role="tooltip"
        aria-hidden
        className={`pointer-events-none absolute right-0 top-full mt-2 w-60 rounded-lg bg-ink/95 p-3 text-left text-xs leading-[18px] text-on-ink shadow-[var(--float)] transition-opacity duration-150 ${
          open ? "opacity-100" : "opacity-0"
        }`}
      >
        {note}
      </span>
    </span>
  );
}
