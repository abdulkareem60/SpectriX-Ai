// Website wordmark: the console's X mark with the approved public name "SpectriX AI" (decision A1).
// Always the light-surface colours; the console's Logo follows the console theme instead.
import { LogoMark } from "@/components/Logo";

export default function Wordmark({ className = "text-xl" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-[0.333em] whitespace-nowrap font-semibold leading-none tracking-[-0.03em] text-[#0f1c28] ${className}`}>
      <LogoMark className="size-[1.333em] shrink-0" />
      <span aria-hidden className="flex items-start">
        <span className="leading-[1.2]">SpectriX</span>
        <span className="ml-[0.4em] mt-[0.46em] text-[0.5em] leading-none tracking-normal text-[#0a6c7e]">AI</span>
      </span>
    </span>
  );
}
