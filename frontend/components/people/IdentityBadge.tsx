import { identityLabel } from "@/lib/people";
import type { IncidentIdentity } from "@/types/people";

/** Who entered, in two words, never a name: lists can be seen over a shoulder. Red only for a confirmed exception. */
export function IdentityBadge({ identity, className = "" }: { identity: IncidentIdentity | undefined; className?: string }) {
  if (!identity) return null;
  const tone = identity.policy_exception
    ? "bg-ui-danger-pill text-ui-danger-text"
    : identity.status === "identified" && identity.permission === "authorised"
      ? "bg-ui-ok-bg text-ui-ok"
      : "bg-ui-control text-ui-text";
  return (
    <span data-testid="identity-badge" data-status={identity.status} className={`inline-flex h-6 items-center whitespace-nowrap rounded px-2 text-xs font-medium ${tone} ${className}`}>
      {identityLabel(identity)}
    </span>
  );
}
