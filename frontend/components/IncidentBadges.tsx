import type { IncidentStatus, ReviewOutcome } from "@/types/incident";

const statusLabel: Record<IncidentStatus, string> = { new: "New", acknowledged: "Acknowledged" };
const statusClass: Record<IncidentStatus, string> = {
  new: "bg-ui-danger-bg text-ui-danger",
  acknowledged: "bg-ui-ok-bg text-ui-ok",
};

export function IncidentStatusBadge({ status }: { status: IncidentStatus }) {
  return (
    <span className={`inline-flex rounded px-2 py-1 text-[10px] font-semibold uppercase leading-3 ${statusClass[status] ?? statusClass.acknowledged}`}>
      {statusLabel[status] ?? status}
    </span>
  );
}

// Detections are only *possible* incidents until an operator reviews them.
const reviewLabel: Record<ReviewOutcome, string> = {
  unreviewed: "Possible (unreviewed)",
  confirmed: "Confirmed",
  false_alert: "False alert",
  uncertain: "Uncertain",
};

export function ReviewOutcomeLabel({ outcome }: { outcome: ReviewOutcome }) {
  return <span className="text-xs text-ui-muted">{reviewLabel[outcome] ?? outcome}</span>;
}
