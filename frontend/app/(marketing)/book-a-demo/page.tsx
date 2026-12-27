import type { Metadata } from "next";
import { Suspense } from "react";
import DemoForm from "@/components/marketing/DemoForm";
import { CheckList, Container, SectionHeader } from "@/components/marketing/ui";
import { SALES_EMAIL } from "@/lib/marketing/site";

export const metadata: Metadata = {
  title: "Book a demo",
  description: "A 30-minute SpectriX AI demo with your camera layout, and a supervised pilot plan if it fits.",
  alternates: { canonical: "/book-a-demo" },
  openGraph: { url: "/book-a-demo" },
};

export default function BookDemoPage() {
  return (
    <section aria-labelledby="demo-title" className="bg-bg py-12 sm:py-20">
      <Container className="grid gap-12 lg:grid-cols-[1fr_1.2fr]">
        <div>
          <SectionHeader
            as="h1"
            id="demo-title"
            eyebrow="Book a demo"
            title="See it on your own site"
            lede="Thirty minutes, with your camera positions and the areas you need kept clear."
          />
          <div className="mt-8">
            <CheckList
              items={[
                "We look at where your cameras are and what they can see",
                "You see an alert decided on footage like yours",
                "If it fits, we agree a pilot with written pass criteria",
              ]}
            />
          </div>
        </div>
        <Suspense fallback={<div className="h-[520px] rounded-xl border border-line bg-card" />}>
          <DemoForm salesEmail={SALES_EMAIL} />
        </Suspense>
      </Container>
    </section>
  );
}
