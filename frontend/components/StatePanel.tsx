interface Props {
  icon: React.ReactNode;
  title: string;
  body?: React.ReactNode;
  action?: React.ReactNode;
  testId?: string;
  /** For narrow cards. */
  compact?: boolean;
  /** The title's element: "h1" when the state replaces the whole page. */
  as?: "p" | "h1";
}

/** The one layout for empty, signed-out, unavailable and error states. */
export default function StatePanel({ icon, title, body, action, testId, compact = false, as: Title = "p" }: Props) {
  return (
    <div data-testid={testId} role="status" className={`flex flex-col items-center justify-center text-center ${compact ? "p-4" : "p-6"}`}>
      <span className="text-ui-muted">{icon}</span>
      <Title className={`font-semibold ${compact ? "mt-3 text-sm" : "mt-6 text-lg sm:text-xl"}`}>{title}</Title>
      {body && <p className={`max-w-md leading-5 text-ui-muted ${compact ? "mt-1.5 text-xs" : "mt-2.5 text-[13px]"}`}>{body}</p>}
      {action && <div className={`flex flex-wrap justify-center gap-2.5 ${compact ? "mt-4" : "mt-7"}`}>{action}</div>}
    </div>
  );
}

export const solidButton =
  "inline-flex h-11 min-w-[136px] items-center justify-center gap-2 rounded-md bg-ui-solid px-4 text-[13px] font-semibold text-ui-on-solid transition-[filter] hover:brightness-110 disabled:pointer-events-none disabled:opacity-45";
export const quietButton =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md bg-ui-control px-4 text-[13px] font-medium text-ui-text transition-colors hover:bg-ui-control-hover disabled:pointer-events-none disabled:opacity-45";
