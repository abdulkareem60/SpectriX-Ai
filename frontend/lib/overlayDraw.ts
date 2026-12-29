// Markings drawn over camera pictures, with the sizes and colours of the Figma design.

export interface PersonMark {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

/**
 * Person marking from the design: 1 px in a tile; 2 px with "Person · 98%" when expanded. In a crowd a label that
 * would cover another one is left out; its box is still drawn.
 */
export function drawPeople(ctx: CanvasRenderingContext2D, people: PersonMark[], expanded: boolean, maxX: number) {
  ctx.lineWidth = expanded ? 2 : 1;
  ctx.strokeStyle = "#65d9e8";
  for (const p of people) {
    ctx.beginPath();
    ctx.roundRect(p.x, p.y, p.w, p.h, 1);
    ctx.stroke();
  }
  if (!expanded) return;
  const used: [number, number][] = [];
  for (const p of [...people].sort((a, b) => b.w * b.h - a.w * a.h)) {
    const [x, y] = [p.x - 1, Math.max(0, p.y - 28)];
    if (used.some(([ux, uy]) => Math.abs(ux - x) < 100 && Math.abs(uy - y) < 27)) continue;
    used.push([x, y]);
    drawTag(ctx, `Person  ·  ${Math.round(p.score * 100)}%`, x, y, { height: 26, radius: 3, background: "#173d46", color: "#a3f1f7", weight: 600, maxX });
  }
}

export function drawTag(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  o: { height: number; radius: number; background: string; color: string; weight: number; maxX: number },
) {
  ctx.font = `${o.weight} 11px ${getComputedStyle(ctx.canvas).fontFamily}`;
  const width = ctx.measureText(text).width + 18;
  const left = Math.max(0, Math.min(x, o.maxX - width));
  const top = Math.max(0, y);
  ctx.fillStyle = o.background;
  ctx.beginPath();
  ctx.roundRect(left, top, width, o.height, o.radius);
  ctx.fill();
  ctx.fillStyle = o.color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, left + 9, top + o.height / 2 + 0.5);
}
