"use client";

import { useRef } from "react";
import { MAX_POINTS } from "@/lib/polygon";
import type { Zone, ZonePoint } from "@/types/zone";

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const percent = (v: number) => `${(v * 100).toFixed(3)}%`;
const svgPoints = (pts: ZonePoint[]) => pts.map((p) => `${p.x * 100},${p.y * 100}`).join(" ");

interface Props {
  image: string | null;
  /** Width / height of the picture. Corners are fractions of the picture, so the box must have exactly its shape. */
  aspect: number;
  others: Zone[];
  onSelectZone: (zone: Zone) => void;
  /** The zone being edited, or null when only looking. */
  points: ZonePoint[] | null;
  drawing: boolean;
  invalid: boolean;
  enabled: boolean;
  readOnly: boolean;
  selected: number | null;
  onSelect: (index: number | null) => void;
  onChange: (points: ZonePoint[]) => void;
  /** Called before a change starts, so a whole drag is one undo step. */
  onCheckpoint: () => void;
  onFinish: () => void;
  onRemove: (index: number) => void;
}

/** The camera still with the zones on top. Corners are real buttons: drag them, or focus one and use the arrow keys. */
export default function ZoneCanvas(p: Props) {
  const box = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const at = (e: { clientX: number; clientY: number }): ZonePoint => {
    const r = box.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const move = (index: number, to: ZonePoint) => p.onChange(p.points!.map((q, i) => (i === index ? to : q)));

  const onCornerKey = (e: React.KeyboardEvent, index: number) => {
    const step = e.shiftKey ? 0.05 : 0.005;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (delta) {
      e.preventDefault();
      if (!e.repeat) p.onCheckpoint();
      const q = p.points![index];
      move(index, { x: clamp(q.x + delta[0]), y: clamp(q.y + delta[1]) });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      p.onRemove(index);
    }
  };

  const points = p.points ?? [];
  const editable = !!p.points && !p.readOnly;
  const color = p.enabled ? "var(--ui-danger)" : "var(--ui-muted)";

  return (
    <div
      ref={box}
      data-testid="zone-canvas"
      // The picture keeps the dark colours in both themes.
      className={`dark relative w-full select-none overflow-hidden rounded-lg bg-[#18232d] ${editable && p.drawing ? "cursor-crosshair" : ""}`}
      style={{ aspectRatio: p.aspect }}
      onClick={(e) => {
        if (!editable || !p.drawing || points.length >= MAX_POINTS || (e.target as HTMLElement).closest("button")) return;
        p.onCheckpoint();
        p.onChange([...points, at(e)]);
      }}
    >
      {p.image && (
        // eslint-disable-next-line @next/next/no-img-element -- object URL of an authenticated fetch; next/image cannot load it
        <img src={p.image} alt="Still picture from the camera" draggable={false} className="absolute inset-0 h-full w-full" />
      )}

      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
        {p.others.map((z) => (
          <polygon
            key={z.zone_id}
            points={svgPoints(z.points)}
            vectorEffect="non-scaling-stroke"
            strokeWidth={1.5}
            strokeDasharray="6 4"
            stroke={z.enabled ? "var(--ui-danger)" : "var(--ui-muted)"}
            fill={z.enabled ? "var(--ui-danger)" : "var(--ui-muted)"}
            fillOpacity={0.12}
            opacity={p.points ? 0.45 : 1}
          />
        ))}
        {points.length > 1 &&
          (p.drawing ? (
            <polyline points={svgPoints(points)} vectorEffect="non-scaling-stroke" strokeWidth={2} stroke="var(--ui-accent)" fill="var(--ui-accent)" fillOpacity={0.1} />
          ) : (
            <polygon
              points={svgPoints(points)}
              vectorEffect="non-scaling-stroke"
              strokeWidth={2}
              strokeDasharray={p.invalid ? "3 4" : undefined}
              stroke={p.invalid ? "var(--ui-warn)" : color}
              fill={p.invalid ? "var(--ui-warn)" : color}
              fillOpacity={0.2}
            />
          ))}
      </svg>

      {p.others.map((z) => {
        const top = z.points.reduce((a, b) => (b.y < a.y ? b : a));
        return (
          <button
            key={z.zone_id}
            type="button"
            tabIndex={-1} // the list beside the picture is the keyboard route
            disabled={!!p.points}
            onClick={() => p.onSelectZone(z)}
            className={`absolute max-w-[45%] truncate rounded-[3px] px-2 py-1 text-[11px] font-medium leading-3.5 ${z.enabled ? "bg-[#442b31] text-ui-danger-text" : "bg-ui-control text-ui-muted"} ${p.points ? "opacity-50" : ""}`}
            style={{ left: percent(Math.min(top.x, 0.8)), top: `max(2px, calc(${percent(top.y)} - 24px))` }}
          >
            {z.name}
          </button>
        );
      })}

      {editable &&
        !p.drawing &&
        points.length < MAX_POINTS &&
        points.map((a, i) => {
          const b = points[(i + 1) % points.length];
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          return (
            <button
              key={`mid-${i}`}
              type="button"
              aria-label={`Add a corner between corners ${i + 1} and ${((i + 1) % points.length) + 1}`}
              onClick={() => {
                p.onCheckpoint();
                p.onChange([...points.slice(0, i + 1), mid, ...points.slice(i + 1)]);
                p.onSelect(i + 1);
              }}
              className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-[#0b131d]/70 after:absolute after:-inset-2 hover:bg-ui-accent"
              style={{ left: percent(mid.x), top: percent(mid.y) }}
            />
          );
        })}

      {editable &&
        points.map((pt, i) => {
          const closes = p.drawing && i === 0 && points.length >= 3;
          return (
            <button
              key={i}
              type="button"
              data-corner={i}
              aria-label={closes ? "Corner 1, finish the shape" : `Corner ${i + 1}, ${Math.round(pt.x * 100)}% across, ${Math.round(pt.y * 100)}% down`}
              onFocus={() => p.onSelect(i)}
              onKeyDown={(e) => onCornerKey(e, i)}
              onClick={() => closes && p.onFinish()}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                dragging.current = false;
                p.onSelect(i);
              }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                if (!dragging.current) {
                  // Ignore the tiny movement of a plain click or tap.
                  const r = box.current!.getBoundingClientRect();
                  if (Math.hypot(e.clientX - r.left - pt.x * r.width, e.clientY - r.top - pt.y * r.height) < 5) return;
                  dragging.current = true;
                  p.onCheckpoint();
                }
                move(i, at(e));
              }}
              className={`absolute size-3.5 -translate-x-1/2 -translate-y-1/2 touch-none rounded-full border-2 border-white shadow-[0_0_0_1px_#0b131d] after:absolute after:-inset-3 ${closes ? "scale-125 cursor-pointer" : "cursor-move"} ${p.selected === i || closes ? "bg-ui-accent" : "bg-[#0b131d]"}`}
              style={{ left: percent(pt.x), top: percent(pt.y), zIndex: p.selected === i ? 2 : 1 }}
            />
          );
        })}
    </div>
  );
}
