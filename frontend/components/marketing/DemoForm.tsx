"use client";

// Demo request. There is no sales API yet, so the form opens the visitor's email app with the details filled in,
// addressed to NEXT_PUBLIC_SALES_EMAIL. Nothing is sent or stored by this website.
import { useState } from "react";
import { useSearchParams } from "next/navigation";

const interests: Record<string, string> = {
  pilot: "An early access pilot",
  essentials: "Essentials quote",
  professional: "Professional (planned)",
  enterprise: "Enterprise (planned)",
  quote: "A quote",
  cctv: "CCTV connection when available",
  roadmap: "A capability on the roadmap",
  warehousing: "Warehousing",
  manufacturing: "Manufacturing",
  retail: "Retail",
  "commercial-property": "Commercial property",
  education: "Education",
};

const field = "mt-1.5 block h-12 w-full rounded-lg border border-line-strong bg-card px-3 text-base text-fg outline-none focus:border-brand focus:ring-2 focus:ring-brand/20";

export default function DemoForm({ salesEmail }: { salesEmail: string }) {
  const params = useSearchParams();
  const initial = params.get("interest") ?? "pilot";
  const [sent, setSent] = useState(false);

  if (!salesEmail) {
    return (
      <p role="status" className="rounded-xl border border-line bg-card p-6 text-fg2">
        Demo booking opens here shortly. Until then, ask the SpectriX AI team member who shared this site with you.
      </p>
    );
  }

  return (
    <form
      className="grid gap-5 rounded-xl border border-line bg-card p-6 sm:p-8"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const lines = [
          `Name: ${f.get("name")}`,
          `Company: ${f.get("company")}`,
          `Interested in: ${interests[String(f.get("interest"))] ?? f.get("interest")}`,
          `Cameras: ${f.get("cameras")}`,
          "",
          String(f.get("message") ?? ""),
        ];
        const subject = `Demo request: ${f.get("company")}`;
        window.location.href = `mailto:${salesEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join("\n"))}`;
        setSent(true);
      }}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="text-sm font-medium">
          Your name
          <input name="name" required autoComplete="name" className={field} />
        </label>
        <label className="text-sm font-medium">
          Company
          <input name="company" required autoComplete="organization" className={field} />
        </label>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="text-sm font-medium">
          Interested in
          <select name="interest" defaultValue={initial in interests ? initial : "pilot"} className={field}>
            {Object.entries(interests).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium">
          Cameras to cover
          <select name="cameras" defaultValue="1-4" className={field}>
            <option value="1-4">1 to 4</option>
            <option value="5-20">5 to 20</option>
            <option value="20+">More than 20</option>
            <option value="not sure">Not sure yet</option>
          </select>
        </label>
      </div>
      <label className="text-sm font-medium">
        The area you want to watch
        <textarea
          name="message"
          rows={4}
          placeholder="For example: forklift aisle at the back of the warehouse, cameras mounted at about 4 m."
          className={`${field} h-auto py-3`}
        />
      </label>
      <div>
        <button type="submit" className="inline-flex h-12 items-center rounded-lg bg-brand px-6 font-medium text-white hover:bg-brand-hover">
          Write the email
        </button>
        <p className="mt-3 text-sm text-fg3">
          Opens your email app with these details, addressed to {salesEmail}. Nothing is sent until you press send there.
        </p>
        {sent && (
          <p role="status" className="mt-3 text-sm text-status-early">
            If your email app did not open, write to {salesEmail} directly.
          </p>
        )}
      </div>
    </form>
  );
}
