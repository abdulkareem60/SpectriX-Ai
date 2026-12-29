import { AlertTriangle, Circle, Loader } from "lucide-react";

export type Tone = "ok" | "busy" | "warn" | "bad" | "off";

const toneClass: Record<Tone, string> = {
  ok: "text-ui-ok",
  busy: "text-ui-accent",
  warn: "text-ui-warn",
  bad: "text-ui-danger-text",
  off: "text-ui-muted",
};

/** A camera's state as a word plus a shape (spinner: working, dot: steady, triangle: needs attention), never colour alone. */
export default function StatusChip({ tone, children, testId }: { tone: Tone; children: React.ReactNode; testId?: string }) {
  const Icon = tone === "busy" ? Loader : tone === "warn" || tone === "bad" ? AlertTriangle : Circle;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${toneClass[tone]}`} data-testid={testId}>
      <Icon size={12} strokeWidth={2.2} aria-hidden className={tone === "busy" ? "animate-spin motion-reduce:animate-none" : tone === "ok" ? "fill-current" : ""} />
      <span>{children}</span>
    </span>
  );
}
