interface Props {
  label: string;
  hint: string;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  testId?: string;
}

/** An on/off setting: the whole row is the control. */
export default function Switch({ label, hint, on, onChange, disabled, testId }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      data-testid={testId}
      onClick={() => onChange(!on)}
      className="mt-4 flex min-h-[60px] w-full items-center justify-between gap-4 rounded-md bg-ui-panel px-3.5 py-2.5 text-left transition-colors enabled:hover:bg-ui-control"
    >
      <span className="min-w-0">
        <span className="block text-[13px] font-medium leading-4">{label}</span>
        <span className="mt-1.5 block text-xs leading-4 text-ui-muted">{hint}</span>
      </span>
      <span aria-hidden className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-ui-ok" : "bg-ui-dim"} ${disabled ? "opacity-60" : ""}`}>
        <span className={`absolute left-0.5 top-0.5 size-4 rounded-full bg-white transition-transform ${on ? "translate-x-4" : ""}`} />
      </span>
    </button>
  );
}
