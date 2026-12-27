import type { Metadata } from "next";
import { pageMetadata } from "@/lib/marketing/site";
import { Container, SectionHeader } from "@/components/marketing/ui";

export const metadata: Metadata = pageMetadata({
  title: "Footage and image credits",
  description:
    "Sources and licences of the footage and images on the SpectriX AI website.",
  path: "/credits",
});

const rows = [
  {
    what: "Detection footage (Home hero, capability cards, AI capabilities)",
    source: "Pexels videos 4280746, 4281236, 4281237 and 6046361 (pexels.com/video/<number>)",
    licence: "Pexels licence (free to use and modify)",
    changes: "Resized, cut and looped. Boxes and zones are drawn from the SpectriX AI detector's real output; zones are drawn for demonstration.",
  },
  {
    what: "Illustrative industry footage and tiles (Solutions, Home)",
    source: "AI-generated with Google Flow (Veo 3.1 Lite), December 2026",
    licence: "Generated for SpectriX AI under the Google Flow terms",
    changes: "Cut to a 7.5 s loop and compressed. Marked as AI-generated in an info note on each use and in the footer. Never used to show a detection result.",
  },
];

export default function CreditsPage() {
  return (
    <section aria-labelledby="credits-title" className="bg-bg py-12 sm:py-20">
      <Container>
        <SectionHeader as="h1" id="credits-title" title="Footage and image credits" lede="Where every picture on this site comes from, and what was done to it." />
        <div className="mt-10 overflow-x-auto rounded-xl border border-line bg-card">
          <table className="w-full min-w-[720px] text-left text-[15px]">
            <thead>
              <tr className="border-b border-line text-sm text-fg3">
                <th scope="col" className="p-4 font-semibold">Used for</th>
                <th scope="col" className="p-4 font-semibold">Source</th>
                <th scope="col" className="p-4 font-semibold">Licence</th>
                <th scope="col" className="p-4 font-semibold">Changes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.what} className="border-t border-line align-top">
                  <th scope="row" className="p-4 font-medium">{r.what}</th>
                  <td className="p-4 text-fg2">{r.source}</td>
                  <td className="p-4 text-fg2">{r.licence}</td>
                  <td className="p-4 text-fg2">{r.changes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Container>
    </section>
  );
}
