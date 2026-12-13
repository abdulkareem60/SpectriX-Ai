import type { ZonePoint } from "@/types/zone";

// The same rules as backend/app/schemas/zones.py (check_polygon), so the editor can explain a problem while drawing.
// The API stays the authority and checks every save again.
export const MIN_POINTS = 3;
export const MAX_POINTS = 32;
export const MIN_AREA_FRACTION = 0.001;
const DUPLICATE_TOLERANCE = 1e-6;
const EPS = 1e-12;

/** Area as a fraction of the frame (shoelace formula). */
export function polygonArea(pts: ZonePoint[]): number {
  let sum = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    sum += p.x * q.y - q.x * p.y;
  });
  return Math.abs(sum) / 2;
}

/** Why this outline cannot be a zone, in words for the operator; null when it is fine. */
export function polygonProblem(pts: ZonePoint[]): string | null {
  const n = pts.length;
  if (n < MIN_POINTS) return `Add at least ${MIN_POINTS} points.`;
  if (n > MAX_POINTS) return `A zone can have at most ${MAX_POINTS} points.`;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) < DUPLICATE_TOLERANCE) return `Points ${i + 1} and ${j + 1} are in the same place.`;
    }
  }
  if (pts.slice(2).every((p) => Math.abs(orient(pts[0], pts[1], p)) <= EPS)) return "All points lie on one line.";
  for (let i = 0; i < n; i++) {
    const [a1, a2] = [pts[i], pts[(i + 1) % n]];
    for (let j = i + 1; j < n; j++) {
      const [b1, b2] = [pts[j], pts[(j + 1) % n]];
      const next = j === i + 1;
      if (next || (i === 0 && j === n - 1)) {
        const [shared, p, q] = next ? [a2, a1, b2] : [a1, a2, b1];
        if (foldsBack(shared, p, q)) return "The boundary folds back on itself. Move a point or undo.";
      } else if (segmentsTouch(a1, a2, b1, b2)) return "Edges can’t cross. Move a point or undo the last change.";
    }
  }
  if (polygonArea(pts) < MIN_AREA_FRACTION) return "The zone is too small to alert reliably. Make it larger.";
  return null;
}

const orient = (a: ZonePoint, b: ZonePoint, c: ZonePoint) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

const onSegment = (a: ZonePoint, b: ZonePoint, p: ZonePoint) =>
  Math.min(a.x, b.x) - EPS <= p.x && p.x <= Math.max(a.x, b.x) + EPS && Math.min(a.y, b.y) - EPS <= p.y && p.y <= Math.max(a.y, b.y) + EPS;

function segmentsTouch(a1: ZonePoint, a2: ZonePoint, b1: ZonePoint, b2: ZonePoint): boolean {
  const [d1, d2, d3, d4] = [orient(b1, b2, a1), orient(b1, b2, a2), orient(a1, a2, b1), orient(a1, a2, b2)];
  const opposite = (p: number, q: number) => (p > EPS && q < -EPS) || (p < -EPS && q > EPS);
  if (opposite(d1, d2) && opposite(d3, d4)) return true;
  return (
    (Math.abs(d1) <= EPS && onSegment(b1, b2, a1)) ||
    (Math.abs(d2) <= EPS && onSegment(b1, b2, a2)) ||
    (Math.abs(d3) <= EPS && onSegment(a1, a2, b1)) ||
    (Math.abs(d4) <= EPS && onSegment(a1, a2, b2))
  );
}

function foldsBack(shared: ZonePoint, p: ZonePoint, q: ZonePoint): boolean {
  if (Math.abs(orient(shared, p, q)) > EPS) return false;
  return (p.x - shared.x) * (q.x - shared.x) + (p.y - shared.y) * (q.y - shared.y) > 0;
}

/** A zone ID from its name ("Dock C" -> "dock-c"), not yet used on the camera. */
export function zoneIdFrom(name: string, taken: string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56).replace(/-+$/, "") || "zone";
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}
