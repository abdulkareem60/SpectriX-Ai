import type { IncidentStatus, ReviewOutcome } from "@/types/incident";

const statusLabel: Record<IncidentStatus, string> = { new: "New", acknowledged: "Acknowledged" };

export function IncidentStatusBadge({ status, className = "" }: { status: IncidentStatus; className?: string }) {
  return <span className={`inline-flex h-7 w-[126px] items-center rounded bg-ui-control px-2.5 text-xs ${status === "new" ? "" : "text-ui-ok"} ${className}`}>{statusLabel[status] ?? status}</span>;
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
