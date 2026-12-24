import { Check, LoaderCircle, Minus, X } from "lucide-react";
import { CHECKS, seconds } from "@/lib/response";
import type { Incident } from "@/types/incident";

/** The chain from the camera to a person, link by link. */
export default function DrillChecks({ drill }: { drill: Incident }) {
  const running = drill.checks.find((c) => c.state === "pending")?.name;
  return (
    <ol className="mt-3 grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3" data-testid="drill-checks">
      {drill.checks.map((c) => (
        <li key={c.name} data-check={c.name} data-state={c.state} className="flex gap-3 border-b border-ui-line py-3">
          <span className={`mt-px flex size-5 shrink-0 items-center justify-center rounded-full ${c.state === "passed" ? "bg-ui-ok-bg text-ui-ok" : c.state === "failed" ? "bg-ui-danger-bg text-ui-danger-text" : "bg-ui-control text-ui-muted"}`}>
            {c.state === "passed" ? <Check size={13} /> : c.state === "failed" ? <X size={13} /> : c.name === running && !drill.resolved_at ? <LoaderCircle size={13} className="animate-spin" /> : <Minus size={13} />}
          </span>
          <span className="min-w-0 text-[13px] leading-5">
            <span className={c.state === "skipped" ? "text-ui-muted" : "font-medium"}>{CHECKS[c.name]}</span>
            <span className="sr-only">: {c.state}</span>
            {c.ms !== null && c.state === "passed" && c.name !== "camera" && <span className="ml-2 text-xs tabular-nums text-ui-muted">{seconds(c.ms)}</span>}
            {(c.detail || c.state === "skipped") && <span className={`block text-xs leading-[18px] ${c.state === "failed" ? "text-ui-danger-text" : "text-ui-muted"}`}>{c.detail ?? "Not reached"}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
