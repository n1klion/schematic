import { describe, expect, it } from "vitest";
import { type Glyph, type GlyphSource, SDF_SIZE } from "./glyphs";
import { BADGE_GAP, BADGE_H, HEADER_BADGE_INSET, badgeRect, badgeText, buildBadges, hitBadge, placeBadges, rowAt } from "./badges";
import { GLYPH_WORDS, HEADER, RECT_WORDS, ROW } from "./scene";
import { light, rgba } from "./theme";

const atlas: GlyphSource = {
  glyph(): Glyph {
    return { u: 0, v: 0, w: 1, h: 1, left: 0, top: 0, advance: SDF_SIZE / 2 };
  },
};

describe("rowAt", () => {
  it("maps a local y to the header or a column", () => {
    expect(rowAt(0, 3)).toBeNull();
    expect(rowAt(HEADER - 0.1, 3)).toBeNull();
    expect(rowAt(HEADER, 3)).toBe(0);
    expect(rowAt(HEADER + ROW - 0.1, 3)).toBe(0);
    expect(rowAt(HEADER + ROW, 3)).toBe(1);
    expect(rowAt(HEADER + 3 * ROW - 1, 3)).toBe(2);
  });
  it("treats the area below the last column as the table", () => {
    expect(rowAt(HEADER + 3 * ROW, 3)).toBeNull();
    expect(rowAt(HEADER + 5, 0)).toBeNull();
  });
});

describe("badgeRect", () => {
  it("sits right of the card, centered on the column row", () => {
    const r = badgeRect(200, 2, 6);
    expect(r.x).toBe(200 + BADGE_GAP);
    expect(r.y + r.h / 2).toBe(HEADER + 2 * ROW + ROW / 2);
    expect(r.h).toBe(BADGE_H);
  });
  it("centers a table badge on the header, inside the card at the right end", () => {
    const r = badgeRect(200, null, 6);
    expect(r.y + r.h / 2).toBe(HEADER / 2);
    expect(r.x + r.w).toBe(200 - HEADER_BADGE_INSET);
  });
  it("is at least round and grows with the text", () => {
    expect(badgeRect(100, null, 1).w).toBe(BADGE_H);
    expect(badgeRect(100, null, 30).w).toBeGreaterThan(BADGE_H);
  });
});

describe("badgeText", () => {
  it("caps big counts", () => {
    expect(badgeText(3)).toBe("3");
    expect(badgeText(99)).toBe("99");
    expect(badgeText(100)).toBe("99+");
  });
});

describe("hitBadge", () => {
  const sizes = [200, 90, 160, 70];
  const badges = placeBadges(
    [
      { slot: 0, column: 1, anchor: { table: "t0", column: "a" }, count: 2 },
      { slot: 1, column: null, anchor: { table: "t1", column: null }, count: 1 },
    ],
    sizes,
    atlas,
  );
  const positions = [100, 100, 500, 0];

  it("finds the badge by its moved position", () => {
    const b = badges[0]!.rect;
    const cx = 100 + b.x + b.w / 2;
    const cy = 100 + b.y + b.h / 2;
    expect(hitBadge(badges, positions, cx, cy)?.anchor.table).toBe("t0");
    // after dragging the table the badge follows
    expect(hitBadge(badges, [150, 120, 500, 0], cx, cy)).toBeNull();
    expect(hitBadge(badges, [150, 120, 500, 0], cx + 50, cy + 20)?.anchor.table).toBe("t0");
  });
  it("misses the card itself and uses the slop", () => {
    expect(hitBadge(badges, positions, 150, 150)).toBeNull();
    const b = badges[1]!.rect;
    const x = 500 + b.x + b.w + 1;
    const y = b.y + b.h / 2;
    expect(hitBadge(badges, positions, x, y)).toBeNull();
    expect(hitBadge(badges, positions, x, y, 2)?.anchor.table).toBe("t1");
  });
});

describe("buildBadges", () => {
  it("makes a rect and the text glyphs per badge, attached to the slot", () => {
    const badges = placeBadges([{ slot: 3, column: null, anchor: { table: "t", column: null }, count: 12 }], [0, 0, 0, 0, 0, 0, 160, 50], atlas);
    const { rects, glyphs } = buildBadges(badges, atlas, light);
    expect(rects.count).toBe(1);
    expect(glyphs.count).toBe(2);
    expect(rects.u32[4]).toBe(rgba(light.comment));
    expect(rects.u32[7]).toBe(3);
    expect(glyphs.u32[6]).toBe(3);
    expect(RECT_WORDS).toBe(rects.words);
    expect(GLYPH_WORDS).toBe(glyphs.words);
  });
});
