/**
 * The SpectriX Ai logo from Figma: the X mark, the wordmark (Inter Semi Bold, -3%) and the small raised "Ai".
 * Every size is in em of the wordmark (24 px in the design), so `className` only needs a text size.
 */
export function LogoMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" strokeWidth={5} className={className} aria-hidden>
      <path d="M7 7.1 24.5 25.1" stroke="#22a6b8" />
      <path d="M5.1 27 27.2 4.6" stroke="#5cd6e6" />
    </svg>
  );
}

export default function Logo({ className = "text-2xl" }: { className?: string }) {
  return (
    <span role="img" aria-label="SpectriX Ai" className={`inline-flex items-center gap-[0.333em] whitespace-nowrap font-semibold leading-none tracking-[-0.03em] text-[#0f1c28] dark:text-[#e8eef5] ${className}`}>
      <LogoMark className="size-[1.333em] shrink-0" />
      <span aria-hidden className="flex items-start">
        <span className="leading-[1.2]">SpectriX</span>
        <span className="ml-[0.5em] mt-[0.46em] text-[0.5em] leading-none tracking-normal text-[#0b7f92] dark:text-[#5cd6e6]">Ai</span>
      </span>
    </span>
  );
}
