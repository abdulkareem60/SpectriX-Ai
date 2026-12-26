import { ChevronDown } from "lucide-react";

interface Props<T extends string> {
  label: string;
  value: T;
  onChange: (value: T) => void;
  /** Show the label above the control. Otherwise only screen readers hear it. */
  labelled?: boolean;
  /** On a card, which has the page control's own colour. */
  onCard?: boolean;
  disabled?: boolean;
  /** Size and visibility of the control. */
  className?: string;
  children: React.ReactNode;
}

/** The one drop-down of the console: a native select with the console's height, arrow and colours. */
export default function Select<T extends string>({ label, value, onChange, labelled, onCard, disabled, className = "", children }: Props<T>) {
  return (
    <label className={`relative block min-w-0 ${className}`}>
      <span className={labelled ? "mb-1.5 block text-xs text-ui-muted" : "sr-only"}>{label}</span>
      <span className="relative block">
        <select
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value as T)}
          className={`h-11 w-full cursor-pointer appearance-none truncate rounded-md border border-ui-line pl-3 pr-10 text-[13px] font-medium text-ui-text transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${onCard ? "bg-ui-control enabled:hover:bg-ui-control-hover" : "bg-ui-panel enabled:hover:bg-ui-control"}`}
        >
          {children}
        </select>
        <ChevronDown size={18} strokeWidth={1.7} aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ui-muted" />
      </span>
    </label>
  );
}
