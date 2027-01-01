import type { Metadata } from "next";
import Link from "next/link";
import MessagePage from "@/components/MessagePage";
import { solidButton } from "@/components/StatePanel";

export const metadata: Metadata = { title: "Page not found – SpectriX Ai" };

export default function NotFound() {
  return (
    <MessagePage
      title="Page not found"
      body="The address may be wrong, or the page may have moved."
      action={
        <Link href="/dashboard" className={solidButton}>
          Go to dashboard
        </Link>
      }
    />
  );
}
