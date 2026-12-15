// The area an image export covers: everything drawn (cards, group boxes, line curves and their markers, comment
// badges) plus a margin.

import { placeBadges } from "../render/badges";
import { bezierAt } from "../render/lineGeometry";
import { groupBoxes } from "../render/scene";
import { EXPORT_PADDING } from "./options";
import { type DiagramSnapshot, lineGeometry, slotSizes } from "./snapshot";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Cardinality markers reach this far from a card's edge, world units. */
export const MARKER_REACH = 8;
const CURVE_SAMPLES = 24;

/** The box around everything drawn, or null for an empty diagram. */
export function contentBounds(s: DiagramSnapshot, opts: { badges: boolean }): Rect | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number, w = 0, h = 0) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x + w);
    y1 = Math.max(y1, y + h);
  };
  const sizes = slotSizes(s);
  for (let i = 0; i < s.tables.length; i++) add(s.positions[i * 2]!, s.positions[i * 2 + 1]!, sizes[i * 2]!, sizes[i * 2 + 1]!);
  if (x0 === Infinity) return null;
  for (const g of groupBoxes(s.schema, s.tables, s.positions, sizes)) add(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0);
  for (const l of lineGeometry(s)) {
    // Curves bulge past the cards (a self-reference loops outside; a long link swings out by its control offset).
    for (let k = 0; k <= CURVE_SAMPLES; k++) {
      const [x, y] = bezierAt(l.cp, k / CURVE_SAMPLES);
      add(x, y);
    }
    for (const [x, y] of [[l.cp[0]!, l.cp[1]!], [l.cp[6]!, l.cp[7]!]] as const) add(x - MARKER_REACH, y - MARKER_REACH, 2 * MARKER_REACH, 2 * MARKER_REACH);
  }
  if (opts.badges) {
    for (const b of placeBadges(s.badges, sizes, s.atlas)) add(s.positions[b.slot * 2]! + b.rect.x, s.positions[b.slot * 2 + 1]! + b.rect.y, b.rect.w, b.rect.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** `contentBounds` plus the margin, on whole world units (so a picture's pixels line up at any integer scale). */
export function exportBounds(s: DiagramSnapshot, opts: { badges: boolean }, padding = EXPORT_PADDING): Rect | null {
  const c = contentBounds(s, opts);
  if (!c) return null;
  const x = Math.floor(c.x - padding);
  const y = Math.floor(c.y - padding);
  return { x, y, w: Math.ceil(c.x + c.w + padding) - x, h: Math.ceil(c.y + c.h + padding) - y };
}
