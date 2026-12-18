"use client";

import { FileCheck, Loader, Lock } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { card } from "@/components/insights/InsightsControls";
import { isSupervisor } from "@/components/navigation";

/**
 * Registered people (consented recognition at one recognition point). Nothing behind this page exists yet: there is
 * no people, consent or recognition API, and recognition has not been approved. So the page shows the design's
 * "isn't set up" state rather than an empty list that would suggest the feature works.
 */
export default function PeoplePage() {
  const { state: auth } = useAuth();
  const allowed = auth.status === "signed-in" && isSupervisor(auth.role);

  return (
    <div className="p-4 pb-8 sm:p-7">
      <h1 className="text-[28px] font-semibold leading-[34px]">Registered people</h1>
      <p className="mt-1.5 text-[13px] leading-5 text-ui-muted">People who agreed to be recognised. Recognition never cancels an incident.</p>

      <section className={`${card} mt-4 flex min-h-[380px] flex-col items-center justify-center px-6 py-12 text-center`} role="status" data-testid="people-state">
        {auth.status === "loading" ? (
          <p className="flex items-center gap-2.5 text-[13px] text-ui-muted">
            <Loader size={18} className="animate-spin" /> Loading…
          </p>
        ) : (
          <>
            <span className="flex size-16 items-center justify-center rounded-xl bg-ui-control text-ui-muted">
              {allowed ? <FileCheck size={26} strokeWidth={1.5} /> : <Lock size={26} strokeWidth={1.5} />}
            </span>
            <h2 className="mt-6 text-[22px] font-semibold leading-7">
              {allowed ? "Registered people isn’t set up" : "Registered people is for supervisors and administrators"}
            </h2>
            <p className="mt-4 max-w-[460px] text-[13px] leading-[18px] text-ui-muted">
              {allowed
                ? "Recognising registered people needs an approved recognition point and consent policy. Contact your administrator."
                : "Ask a supervisor or administrator if you need to register someone or update their consent."}
            </p>
          </>
        )}
      </section>
    </div>
  );
}
