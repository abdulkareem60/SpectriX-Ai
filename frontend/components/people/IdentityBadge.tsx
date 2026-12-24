import { IDENTITY_LABEL } from "@/lib/people";
import type { IncidentIdentity } from "@/types/people";

const tone = {
  valid_permission: "bg-ui-ok-bg text-ui-ok",
  invalid_permission: "bg-ui-danger-pill text-ui-danger-text",
  not_confirmed: "bg-ui-control text-ui-text",
};

/** Valid permission, No valid permission or Not confirmed. Never a name: lists can be seen over a shoulder. */
export function IdentityBadge({ identity, className = "" }: { identity: IncidentIdentity | undefined; className?: string }) {
  if (!identity) return null;
  return (
    <span data-testid="identity-badge" className={`inline-flex h-6 items-center whitespace-nowrap rounded px-2 text-xs font-medium ${tone[identity.status]} ${className}`}>
      {IDENTITY_LABEL[identity.status]}
    </span>
  );
}
