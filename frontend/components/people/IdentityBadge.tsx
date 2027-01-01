import { Ban, CircleHelp, EyeOff, ScanFace, ShieldAlert, UserRoundX } from "lucide-react";
import { type IdentityTone, identityTag } from "@/lib/people";
import type { IncidentIdentity } from "@/types/people";

// Colour is never the only cue (WCAG 1.4.1): each state has its own icon and words, and the border style differs.
const TONE: Record<IdentityTone, { icon: typeof ScanFace; className: string }> = {
  exception: { icon: ShieldAlert, className: "bg-ui-danger-pill text-ui-danger-text" },
  likely: { icon: ScanFace, className: "bg-ui-control text-ui-text ring-1 ring-ui-line" },
  unclear: { icon: CircleHelp, className: "bg-ui-warn-bg text-ui-warn" },
  unknown: { icon: UserRoundX, className: "bg-ui-control text-ui-text" },
  none: { icon: EyeOff, className: "border border-dashed border-ui-line text-ui-muted" },
  rejected: { icon: Ban, className: "border border-ui-line text-ui-muted" },
};

/** Who entered, in a few words with an icon. Never a name: lists can be seen over a shoulder. Not interactive. */
export function IdentityBadge({ identity, className = "" }: { identity: IncidentIdentity | undefined; className?: string }) {
  if (!identity) return null;
  const tag = identityTag(identity);
  const { icon: Icon, className: tone } = TONE[tag.tone];
  return (
    <span data-testid="identity-badge" data-status={identity.status} className={`inline-flex h-6 max-w-full items-center gap-1.5 whitespace-nowrap rounded px-2 text-xs font-medium ${tone} ${className}`}>
      <Icon size={13} aria-hidden="true" className="shrink-0" />
      <span className="truncate">
        <span className="sr-only">Face check: </span>
        {tag.label}
      </span>
    </span>
  );
}
