// Comment badges: a small rounded counter just outside the right edge of a card, next to the commented row. A table's
// badge sits inside its header at the right, over the comment bubble icon (the native look: the bubble in the header). Badges are slot-attached instances in their own layer, so dragging a table moves its badges
// at no cost; the layer is rebuilt only when the counts (or the diagram) change.

import type { ThreadAnchor } from "../api/comments";
import { type GlyphSource, measureText } from "./glyphs";
import { Builder, HEADER, type Instances, ROW } from "./scene";

/** Gap between a header badge and the card's right edge, world units. */
export const HEADER_BADGE_INSET = 6;
import { type Theme, rgba } from "./theme";

export const BADGE_H = 16;
/** Gap between the card's right edge and the badge, world units. */
export const BADGE_GAP = 4;
const BADGE_PX = 10;
const BADGE_PAD = 5;

/** A rectangle in table-local coordinates. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One badge: the slot it hangs on, where (table-local), and what it stands for. */
export interface PlacedBadge {
  slot: number;
  rect: Rect;
  anchor: ThreadAnchor;
  count: number;
}

/** What to show on a badge: the count, capped. */
export const badgeText = (n: number) => (n > 99 ? "99+" : String(n));

/** The row of a table-local y: the column index, or null for the header (and for the area below the last column). */
export function rowAt(localY: number, columnCount: number): number | null {
  if (localY < HEADER) return null;
  const i = Math.floor((localY - HEADER) / ROW);
  return i < columnCount ? i : null;
}

/** Table-local rectangle of a badge: right of the card (width `w`) for a column row, inside the header's right end
 * for the table itself. */
export function badgeRect(w: number, column: number | null, textW: number): Rect {
  const cy = column === null ? HEADER / 2 : HEADER + column * ROW + ROW / 2;
  const bw = Math.max(BADGE_H, Math.ceil(textW) + 2 * BADGE_PAD);
  if (column === null) return { x: w - HEADER_BADGE_INSET - bw, y: cy - BADGE_H / 2, w: bw, h: BADGE_H };
  return { x: w + BADGE_GAP, y: cy - BADGE_H / 2, w: bw, h: BADGE_H };
}

export interface BadgeSource {
  /** Index into `sizes`/`positions` (slot order). */
  slot: number;
  column: number | null;
  anchor: ThreadAnchor;
  count: number;
}

/** Places badges. `sizes` is `[w, h]` per slot. */
export function placeBadges(items: BadgeSource[], sizes: ArrayLike<number>, atlas: GlyphSource): PlacedBadge[] {
  return items.map((it) => ({
    slot: it.slot,
    rect: badgeRect(sizes[it.slot * 2]!, it.column, measureText(atlas, badgeText(it.count), BADGE_PX, 1)),
    anchor: it.anchor,
    count: it.count,
  }));
}

/** The topmost badge under a world point (`slop` widens every badge on all sides); `positions` is `[x, y]` per slot. */
export function hitBadge(badges: readonly PlacedBadge[], positions: ArrayLike<number>, x: number, y: number, slop = 0): PlacedBadge | null {
  for (let i = badges.length - 1; i >= 0; i--) {
    const b = badges[i]!;
    const bx = positions[b.slot * 2]! + b.rect.x;
    const by = positions[b.slot * 2 + 1]! + b.rect.y;
    if (x >= bx - slop && x <= bx + b.rect.w + slop && y >= by - slop && y <= by + b.rect.h + slop) return b;
  }
  return null;
}

/** GPU instances of the badges: a rounded rect and the count text each. */
export function buildBadges(badges: readonly PlacedBadge[], atlas: GlyphSource, theme: Theme): { rects: Instances; glyphs: Instances } {
  const b = new Builder(atlas, Math.max(16, badges.length * 2));
  const fill = rgba(theme.comment);
  const white = rgba("#ffffff");
  for (const p of badges) {
    const { x, y, w, h } = p.rect;
    b.rect(x, y, w, h, fill, 0, h / 2, p.slot);
    const text = badgeText(p.count);
    const tw = measureText(atlas, text, BADGE_PX, 1);
    b.text(text, x + (w - tw) / 2, y + h / 2 + BADGE_PX * 0.35, BADGE_PX, 1, white, p.slot);
  }
  return { rects: b.rects, glyphs: b.glyphs };
}
