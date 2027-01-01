"use client";

import { useEffect } from "react";
import Link from "next/link";
import MessagePage from "@/components/MessagePage";
import { quietButton, solidButton } from "@/components/StatePanel";

/** Shown when a page stops working. The cause goes to the console, not to the operator. */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);

  return (
    <MessagePage
      title="This page stopped working"
      body="Try again. If it keeps happening, contact your administrator."
      action={
        <>
          <button type="button" onClick={() => retry()} className={solidButton}>
            Try again
          </button>
          <Link href="/dashboard" className={quietButton}>
            Go to dashboard
          </Link>
        </>
      }
    />
  );
}
