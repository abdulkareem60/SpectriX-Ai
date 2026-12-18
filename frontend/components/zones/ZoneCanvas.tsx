"use client";

import { useRef, useState } from "react";
import { MAX_POINTS, MIN_POINTS } from "@/lib/polygon";
import type { Zone, ZonePoint } from "@/types/zone";

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const percent = (v: number) => `${(v * 100).toFixed(3)}%`;
const svgPoints = (pts: ZonePoint[]) => pts.map((p) => `${p.x * 100},${p.y * 100}`).join(" ");
const centre = (pts: ZonePoint[]): ZonePoint => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });
const ZOOMS = [1, 1.5, 2, 3, 4];

const tag = "absolute z-[3] whitespace-nowrap rounded bg-[#0b1017] text-[11px] font-medium text-ui-accent";

interface Props {
  image: string | null;
  /** Size of the picture in pixels. Points are fractions of the picture, so the box must have exactly its shape. */
  width: number;
  height: number;
  others: Zone[];
  onSelectZone: (zone: Zone) => void;
  /** The zone being viewed or edited, or null when none is. */
  points: ZonePoint[] | null;
  label: string;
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

/** The camera still with the zones on top. Points are real buttons: drag them, or focus one and use the arrow keys. */
export default function ZoneCanvas(p: Props) {
  const box = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [zoom, setZoom] = useState(1);

  const at = (e: { clientX: number; clientY: number }): ZonePoint => {
    const r = box.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const move = (index: number, to: ZonePoint) => p.onChange(p.points!.map((q, i) => (i === index ? to : q)));

  const onPointKey = (e: React.KeyboardEvent, index: number) => {
    const step = e.shiftKey ? 10 : 1; // pixels of the camera picture
    const [dx, dy] = [step / p.width, step / p.height];
    const delta = { ArrowLeft: [-dx, 0], ArrowRight: [dx, 0], ArrowUp: [0, -dy], ArrowDown: [0, dy] }[e.key];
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
  const color = p.invalid ? "#ff8a8a" : p.enabled ? "#65d9e8" : "#8e9eb1";
  const step = ZOOMS.indexOf(zoom);
  const selected = editable && !p.drawing && p.selected !== null ? points[p.selected] : undefined;
  const middle = points.length >= MIN_POINTS && !p.drawing ? centre(points) : null;

  return (
    // The picture keeps the dark colours in both themes.
    <div className="dark relative bg-[#121c28] text-ui-text">
      <div className="overflow-auto overscroll-contain" style={{ aspectRatio: p.width / p.height }}>
        <div
          ref={box}
          data-testid="zone-canvas"
          className={`relative select-none overflow-hidden ${editable && p.drawing ? "cursor-crosshair" : ""}`}
          style={{ width: `${zoom * 100}%`, aspectRatio: p.width / p.height }}
          onClick={(e) => {
            if (!editable || !p.drawing || points.length >= MAX_POINTS || (e.target as HTMLElement).closest("button")) return;
            p.onCheckpoint();
            p.onChange([...points, at(e)]);
          }}
        >
          {p.image && (
            // eslint-disable-next-line @next/next/no-img-element -- object URL of an authenticated fetch; next/image cannot load it
            <img src={p.image} alt="Reference picture from the camera" draggable={false} className="absolute inset-0 h-full w-full" />
          )}

          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
            {p.others.map((z) => (
              <polygon
                key={z.zone_id}
                points={svgPoints(z.points)}
                vectorEffect="non-scaling-stroke"
                strokeWidth={1.5}
                strokeDasharray="6 4"
                stroke={z.enabled ? "#65d9e8" : "#8e9eb1"}
                fill={z.enabled ? "#65d9e8" : "#8e9eb1"}
                fillOpacity={0.08}
                opacity={p.points ? 0.5 : 1}
              />
            ))}
            {points.length > 1 &&
              (p.drawing ? (
                <polyline points={svgPoints(points)} vectorEffect="non-scaling-stroke" strokeWidth={3} stroke="#65d9e8" fill="#65d9e8" fillOpacity={0.08} />
              ) : (
                <polygon points={svgPoints(points)} vectorEffect="non-scaling-stroke" strokeWidth={3} stroke={color} fill={color} fillOpacity={0.2} />
              ))}
          </svg>

          {p.others.map((z) => {
            const c = centre(z.points);
            return (
              <button
                key={z.zone_id}
                type="button"
                tabIndex={-1} // the list beside the picture is the keyboard route
                disabled={editable}
                onClick={() => p.onSelectZone(z)}
                className={`${tag} max-w-[45%] -translate-x-1/2 -translate-y-1/2 truncate px-3 py-1.5 ${p.points ? "opacity-60" : ""} ${z.enabled ? "" : "text-ui-muted"}`}
                style={{ left: percent(c.x), top: percent(c.y) }}
              >
                {z.name}
              </button>
            );
          })}
          {middle && (
            <span className={`${tag} pointer-events-none max-w-[60%] -translate-x-1/2 -translate-y-1/2 truncate px-3 py-2 ${p.invalid ? "text-ui-danger-text" : ""}`} style={{ left: percent(middle.x), top: percent(middle.y) }}>
              {p.label}
            </span>
          )}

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
                  aria-label={`Add a point between points ${i + 1} and ${((i + 1) % points.length) + 1}`}
                  onClick={() => {
                    p.onCheckpoint();
                    p.onChange([...points.slice(0, i + 1), mid, ...points.slice(i + 1)]);
                    p.onSelect(i + 1);
                  }}
                  className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-[#0b131d]/70 after:absolute after:-inset-2 hover:bg-ui-accent"
                  style={{ left: percent(mid.x), top: percent(mid.y) }}
                />
              );
            })}

          {editable &&
            points.map((pt, i) => {
              const closes = p.drawing && i === 0 && points.length >= MIN_POINTS;
              const active = p.selected === i || closes;
              return (
                <button
                  key={i}
                  type="button"
                  data-point={i}
                  aria-label={closes ? "Point 1, close the polygon" : `Point ${i + 1}, ${Math.round(pt.x * p.width)} px across, ${Math.round(pt.y * p.height)} px down`}
                  onFocus={() => p.onSelect(i)}
                  onKeyDown={(e) => onPointKey(e, i)}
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
                  className={`absolute flex size-[19px] -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center rounded-full border-2 border-[#65d9e8] bg-white text-[10px] font-semibold text-[#0b1017] after:absolute after:-inset-3.5 after:rounded-full ${active ? "after:border-2 after:border-[#65d9e8] after:bg-[#65d9e8]/15" : ""} ${closes ? "cursor-pointer" : "cursor-move"}`}
                  style={{ left: percent(pt.x), top: percent(pt.y), zIndex: p.selected === i ? 5 : 4 }}
                >
                  {i + 1}
                </button>
              );
            })}
          {selected && (
            <span
              className={`${tag} pointer-events-none z-[6] px-3.5 py-2.5 text-xs max-sm:hidden`}
              style={{ left: `min(${percent(selected.x)}, calc(100% - 250px))`, top: `max(4px, calc(${percent(selected.y)} - 72px))` }}
            >
              Point {p.selected! + 1} selected · Drag to adjust
            </span>
          )}
          {editable && p.drawing && (
            <span className={`${tag} pointer-events-none left-4 top-4 px-3.5 py-2.5 text-xs`}>
              {points.length < MIN_POINTS ? `Click to place point ${points.length + 1}` : "Click point 1 to close the polygon"}
            </span>
          )}
        </div>
      </div>

      {p.image && (
        <div className="flex items-center justify-end gap-0.5 bg-[#0b1017] text-xs font-medium sm:absolute sm:bottom-0 sm:right-0 sm:z-[7]" role="group" aria-label="Zoom">
          <button type="button" aria-label="Zoom out" disabled={step === 0} onClick={() => setZoom(ZOOMS[step - 1])} className={zoomButton}>−</button>
          <span className="w-14 text-center tabular-nums" aria-live="polite">{zoom * 100}%</span>
          <button type="button" aria-label="Zoom in" disabled={step === ZOOMS.length - 1} onClick={() => setZoom(ZOOMS[step + 1])} className={zoomButton}>+</button>
          <button type="button" onClick={() => setZoom(1)} className={zoomButton}>Fit</button>
        </div>
      )}
    </div>
  );
}

const zoomButton = "flex h-[42px] min-w-[42px] items-center justify-center rounded bg-ui-control px-3 transition-colors hover:bg-ui-control-hover disabled:opacity-45";
