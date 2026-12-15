// Geometry of relationship lines on the CPU. Mirrors the endpoint/side/control-point logic of the line vertex shader
// (the shader template takes its constants from here), so hit-testing agrees with what is drawn.

/** Horizontal gap, world units, that makes two tables "side by side": the line then leaves through facing edges. */
export const SIDE_GAP = 24;
/** Minimum distance of a bezier control point from its endpoint, world units. */
export const MIN_OFFSET = 40;
/** Control point offset as a share of the horizontal distance between the endpoints. */
export const OFFSET_K = 0.4;
/** A self-reference bulges this far up (source) and down (target), world units. */
export const LOOP_LIFT = 16;

/** The part of a table the line geometry depends on. */
export interface Box {
  x: number;
  y: number;
  w: number;
}

/**
 * Bezier control points `[x0, y0, x1, y1, x2, y2, x3, y3]` of a line from row `rowA` (y offset inside the card) of
 * `a` to row `rowB` of `b`. `same` is true when both ends are on the same table.
 */
export function lineControlPoints(a: Box, b: Box, rowA: number, rowB: number, same: boolean): number[] {
  let sA = 1;
  let sB = 1;
  if (!same) {
    if (b.x > a.x + a.w + SIDE_GAP) sB = -1;
    else if (b.x + b.w + SIDE_GAP < a.x) sA = -1;
  }
  const x0 = sA > 0 ? a.x + a.w : a.x;
  const y0 = a.y + rowA;
  const x3 = sB > 0 ? b.x + b.w : b.x;
  const y3 = b.y + rowB;
  const off = Math.max(MIN_OFFSET, OFFSET_K * Math.abs(x3 - x0));
  let y1 = y0;
  let y2 = y3;
  if (same) {
    y1 -= LOOP_LIFT;
    y2 += LOOP_LIFT;
  }
  return [x0, y0, x0 + sA * off, y1, x3 + sB * off, y2, x3, y3];
}

/** The curve point at `t` (0..1). */
export function bezierAt(c: readonly number[], t: number): [number, number] {
  const m = 1 - t;
  const k0 = m * m * m;
  const k1 = 3 * m * m * t;
  const k2 = 3 * m * t * t;
  const k3 = t * t * t;
  return [k0 * c[0]! + k1 * c[2]! + k2 * c[4]! + k3 * c[6]!, k0 * c[1]! + k1 * c[3]! + k2 * c[5]! + k3 * c[7]!];
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Distance from a point to the curve, measured to a polyline of `samples` segments. Returns `Infinity` early when the
 * point is further than `limit` from the control polygon's bounding box (the curve lies inside the control hull).
 */
export function distanceToCurve(c: readonly number[], x: number, y: number, limit = Infinity, samples = 24): number {
  const minX = Math.min(c[0]!, c[2]!, c[4]!, c[6]!);
  const maxX = Math.max(c[0]!, c[2]!, c[4]!, c[6]!);
  const minY = Math.min(c[1]!, c[3]!, c[5]!, c[7]!);
  const maxY = Math.max(c[1]!, c[3]!, c[5]!, c[7]!);
  if (x < minX - limit || x > maxX + limit || y < minY - limit || y > maxY + limit) return Infinity;
  let best = Infinity;
  let [px, py] = bezierAt(c, 0);
  for (let i = 1; i <= samples; i++) {
    const [qx, qy] = bezierAt(c, i / samples);
    best = Math.min(best, distanceToSegment(x, y, px, py, qx, qy));
    px = qx;
    py = qy;
  }
  return best;
}
