// Geometry of relationship lines on the CPU. Port of the native apps' `EdgeGeometry.path` (DBGram/TableRenderer.swift):
// a line leaves and enters a card horizontally through a straight stub, the cardinality marker sits on the card edge
// inside the stub, and the bezier runs between the two stub ends. The line vertex shader takes its constants from here,
// so hit-testing and the SVG export agree with what is drawn.

/** Horizontal gap, world units, that makes two tables "side by side": the line then leaves through facing edges. */
export const SIDE_GAP = 24;
/** Length of the straight piece between a card edge and the start of the curve (`Anchor.stub` without the optional circle). */
export const STUB = 16;
/** Crow's foot: the apex is this far from the card edge, the two outer strokes start `MANY_SPREAD` above and below the line. */
export const MANY_LEN = 12;
export const MANY_SPREAD = 6;
/** Bar of a "one" end: its distance from the card edge and half length. */
export const ONE_X = 9;
export const ONE_SPREAD = 5;
/** Control point reach of a self-reference: `SELF_REACH + SELF_REACH_K * |dy|`, from the card edge. */
export const SELF_REACH = 46;
export const SELF_REACH_K = 0.15;
/** Control point reach when both ends leave through the same side: `max(SAME_SIDE_MIN, |dx| + SAME_SIDE_PAD)`. */
export const SAME_SIDE_MIN = 50;
export const SAME_SIDE_PAD = 50;
/** Control point reach between facing edges: `clamp(FACING_K * |dx|, FACING_MIN, FACING_MAX)` (min wins over max). */
export const FACING_MIN = 40;
export const FACING_MAX = 260;
export const FACING_K = 0.5;

/** Stub, marker and reach-independent sizes grow by this factor when zoomed out so they keep at least half their on-screen size (native `edgeLineWidth`). */
export function lineScale(zoom: number): number {
  return Math.max(1, 0.5 / zoom);
}

/** The part of a table the line geometry depends on. */
export interface Box {
  x: number;
  y: number;
  w: number;
}

export interface LineShape {
  /** Bezier control points `[x0, y0, x1, y1, x2, y2, x3, y3]` between the two stub ends. */
  cp: number[];
  /** Where the line meets each card edge. */
  from: [number, number];
  to: [number, number];
  /** Side each end leaves its card through: +1 right edge, -1 left edge. */
  sA: 1 | -1;
  sB: 1 | -1;
  /** Stub length (world units). */
  stub: number;
}

/**
 * Geometry of a line from row `rowA` (y offset inside the card) of `a` to row `rowB` of `b`. `same` is true when both
 * ends are on the same table. `k` is `lineScale(zoom)`.
 */
export function lineShape(a: Box, b: Box, rowA: number, rowB: number, same: boolean, k = 1): LineShape {
  const stub = STUB * k;
  let sA: 1 | -1 = 1;
  let sB: 1 | -1 = 1;
  if (!same) {
    if (b.x > a.x + a.w + SIDE_GAP) sB = -1;
    else if (b.x + b.w + SIDE_GAP < a.x) sA = -1;
    else if (a.x + a.w / 2 <= b.x + b.w / 2) {
      sA = -1;
      sB = -1;
    }
  }
  const x0 = sA > 0 ? a.x + a.w : a.x;
  const y0 = a.y + rowA;
  const x3 = sB > 0 ? b.x + b.w : b.x;
  const y3 = b.y + rowB;
  const s1 = x0 + sA * stub;
  const s2 = x3 + sB * stub;
  let cp: number[];
  if (same) {
    const reach = SELF_REACH + SELF_REACH_K * Math.abs(y3 - y0);
    cp = [s1, y0, x0 + reach, y0, x3 + reach, y3, s2, y3];
  } else {
    const dx = Math.abs(s2 - s1);
    const reach = sA === sB ? Math.max(SAME_SIDE_MIN, dx + SAME_SIDE_PAD) : Math.max(FACING_MIN, Math.min(dx * FACING_K, FACING_MAX));
    cp = [s1, y0, s1 + sA * reach, y0, s2 + sB * reach, y3, s2, y3];
  }
  return { cp, from: [x0, y0], to: [x3, y3], sA, sB, stub };
}

/** The bezier of `lineShape` (the part between the stubs). */
export function lineControlPoints(a: Box, b: Box, rowA: number, rowB: number, same: boolean, k = 1): number[] {
  return lineShape(a, b, rowA, rowB, same, k).cp;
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
