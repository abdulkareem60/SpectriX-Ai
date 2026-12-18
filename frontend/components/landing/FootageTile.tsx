import RecordedVideo from "@/components/RecordedVideo";

/** A camera picture for the public pages: prerecorded footage with the product's own person boxes. */
export default function FootageTile({ clip, name, large = false, className = "" }: { clip: string; name: string; large?: boolean; className?: string }) {
  return (
    <div className={`group relative overflow-hidden rounded-2xl bg-[#18232d] ${className}`}>
      <RecordedVideo clip={clip} label={`${name} footage`} overlay={large ? "expanded" : "tile"} controlClassName="right-3 top-3" />
      <span className="absolute left-3 top-3 flex h-6 items-center rounded bg-[#0b131d] px-[9px] text-[10px] font-semibold uppercase text-[#e9eff6]">{name}</span>
    </div>
  );
}
