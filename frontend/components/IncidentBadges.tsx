import type { IncidentStatus, ReviewOutcome } from "@/types/incident";

const statusLabel: Record<IncidentStatus, string> = { new: "New", acknowledged: "Acknowledged" };

/** New or Acknowledged, with the same words and colours in every list and dialog. */
export function IncidentStatusBadge({ status, className = "" }: { status: IncidentStatus; className?: string }) {
  return <span className={`inline-flex h-6 items-center whitespace-nowrap rounded px-2 text-xs font-medium ${status === "new" ? "bg-ui-danger-pill text-ui-danger-text" : "bg-ui-ok-bg text-ui-ok"} ${className}`}>{statusLabel[status] ?? status}</span>;
}

// Detections are only *possible* incidents until an operator reviews them.
const reviewLabel: Record<ReviewOutcome, string> = {
  unreviewed: "Awaiting review",
  confirmed: "Confirmed",
  false_alert: "False alert",
  uncertain: "Uncertain",
};

export function ReviewOutcomeLabel({ outcome }: { outcome: ReviewOutcome }) {
  return <span>{reviewLabel[outcome] ?? outcome}</span>;
}
