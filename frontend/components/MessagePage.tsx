import Link from "next/link";
import Logo from "./Logo";

/** Full-page message with the logo, for pages outside the console layout. */
export default function MessagePage({ title, body, action }: { title: string; body: string; action: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col bg-ui-page p-6 text-ui-text sm:p-8">
      <Link href="/" className="inline-flex h-11 items-center self-start">
        <Logo />
      </Link>
      <div className="flex flex-1 flex-col items-center justify-center pb-11 text-center">
        <h1 className="text-[26px] font-semibold leading-[34px] sm:text-[28px]">{title}</h1>
        <p className="mt-2.5 max-w-md text-sm leading-5 text-ui-muted">{body}</p>
        <div className="mt-7 flex flex-wrap justify-center gap-2.5">{action}</div>
      </div>
    </main>
  );
}
