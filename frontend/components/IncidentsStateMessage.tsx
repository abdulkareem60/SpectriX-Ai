"use client";

import Link from "next/link";
import { Loader, LogIn, ShieldOff, TriangleAlert } from "lucide-react";
import { useAuth } from "./AuthProvider";
import StatePanel, { solidButton } from "./StatePanel";
import type { IncidentsState } from "@/lib/useIncidents";

interface Props {
  state: Exclude<IncidentsState, { phase: "ready" }>;
  onRetry: () => void;
  compact?: boolean;
}

/** Loading, sign-in, access and error states for incident views. */
export default function IncidentsStateMessage({ state, onRetry, compact }: Props) {
  const { signOut } = useAuth();
  const size = compact ? 22 : 32;
  const icon = { size, strokeWidth: 1.4 };

  if (state.phase === "loading") {
    return (
      <p className="flex items-center gap-2.5 p-4 text-[13px] text-ui-muted" role="status" data-testid="incidents-loading">
        <Loader size={18} className="animate-spin" /> Loading incidents…
      </p>
    );
  }
  if (state.phase === "config-error") {
    return <StatePanel compact={compact} icon={<TriangleAlert {...icon} />} title="Incidents aren’t available" body="SpectriX Ai isn’t set up on this site yet. Contact your administrator." testId="incidents-config-error" />;
  }
  if (state.phase === "signed-out") {
    return (
      <StatePanel
        compact={compact}
        icon={<LogIn {...icon} />}
        title="Sign in to view incidents"
        body="Use your operator account to see and review incidents."
        action={<Link href="/login" className={solidButton}>Sign in</Link>}
        testId="incidents-signin-required"
      />
    );
  }
  if (state.error.kind === "unauthenticated") {
    return (
      <StatePanel
        compact={compact}
        icon={<LogIn {...icon} />}
        title="Your session has ended"
        body="Sign in again to continue."
        action={<button type="button" onClick={() => void signOut()} className={solidButton}>Sign in again</button>}
        testId="incidents-unauthenticated"
      />
    );
  }
  if (state.error.kind === "forbidden") {
    return <StatePanel compact={compact} icon={<ShieldOff {...icon} />} title="You don’t have access" body="Ask your administrator for an operator, supervisor or admin role." testId="incidents-forbidden" />;
  }
  return (
    <StatePanel
      compact={compact}
      icon={<TriangleAlert {...icon} />}
      title="Incidents couldn’t load"
      body={state.error.message}
      action={<button type="button" onClick={onRetry} className={solidButton}>Try again</button>}
      testId="incidents-error"
    />
  );
}
