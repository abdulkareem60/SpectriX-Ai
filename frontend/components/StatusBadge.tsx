export type StatusType = "NEW" | "ACKNOWLEDGED" | "SAMPLE" | "UNKNOWN";

interface StatusBadgeProps {
  status: StatusType | string;
}

const statusStyles: Record<string, string> = {
  NEW: "bg-ui-danger-bg text-ui-danger",
  ACKNOWLEDGED: "bg-ui-ok-bg text-ui-ok",
  SAMPLE: "bg-ui-warn-bg text-ui-warn",
  UNKNOWN: "bg-ui-control text-ui-muted",
};

export default function StatusBadge({ status }: StatusBadgeProps) {
  const key = status.toUpperCase();
  const classes = statusStyles[key] ?? statusStyles.UNKNOWN;

  return (
    <span
      className={`inline-flex items-center rounded px-2 py-1 text-[10px] font-semibold uppercase leading-3 ${classes}`}
    >
      {status}
    </span>
  );
}
