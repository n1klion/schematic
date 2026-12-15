import { describe, expect, it } from "vitest";
import { MAX_PIXELS, MAX_SIDE, checkSize, maxScale, planTiles } from "./tiling";

describe("planTiles", () => {
  it("uses one tile for a small picture, cropped to its size", () => {
    const p = planTiles(300, 200, 1);
    expect(p.tiles).toEqual([{ cssX: 0, cssY: 0, px: 0, py: 0, pw: 300, ph: 200 }]);
    expect([p.width, p.height]).toEqual([300, 200]);
  });

  it("scales the picture, not the tile in world units", () => {
    const p = planTiles(300.4, 200, 2);
    expect([p.width, p.height]).toEqual([601, 400]);
    expect(p.tiles).toHaveLength(1);
  });

  it("cuts a wide picture into columns of whole world units", () => {
    const p = planTiles(10000, 500, 3, 4096, 1024);
    expect(p.cssTileW).toBe(1365); // 4096 / 3 floored: a tile is 4095 px
    expect(p.cols).toBe(Math.ceil(30000 / 4095));
    const first = p.tiles[0]!;
    const second = p.tiles[1]!;
    expect(second.px).toBe(first.px + first.pw);
    expect(second.cssX * 3).toBe(second.px);
  });

  it("covers every pixel exactly once", () => {
    for (const [w, h, s] of [[5000, 3000, 1], [3333, 2501, 2], [1000, 7777, 3]] as const) {
      const p = planTiles(w, h, s);
      let area = 0;
      for (const t of p.tiles) {
        expect(t.px + t.pw).toBeLessThanOrEqual(p.width);
        expect(t.py + t.ph).toBeLessThanOrEqual(p.height);
        expect(t.cssX * s).toBe(t.px);
        expect(t.cssY * s).toBe(t.py);
        area += t.pw * t.ph;
      }
      expect(area).toBe(p.width * p.height);
      expect(p.tiles).toHaveLength(p.cols * p.rows);
    }
  });

  it("orders tiles strip by strip", () => {
    const p = planTiles(9000, 2500, 1);
    expect(p.cols).toBe(3);
    expect(p.rows).toBe(3);
    expect(p.tiles.map((t) => t.py)).toEqual([0, 0, 0, 1024, 1024, 1024, 2048, 2048, 2048]);
    expect(p.tiles[8]!.ph).toBe(2500 - 2048);
  });

  it("respects the GPU's smaller limits", () => {
    const p = planTiles(1000, 1000, 1, 512, 256);
    expect(p.cols).toBe(2);
    expect(p.rows).toBe(4);
  });
});

describe("limits", () => {
  it("accepts a big diagram at 1x and rejects it at a scale over the limit", () => {
    // 2,200 tables: roughly 13000 x 10000 world units.
    expect(checkSize(13000, 10000, 1).ok).toBe(true);
    expect(checkSize(13000, 10000, 2).ok).toBe(false);
    expect(maxScale(13000, 10000)).toBe(1);
    expect(maxScale(1000, 800)).toBe(3);
  });

  it("explains why a picture is too large", () => {
    expect(checkSize(MAX_SIDE + 1, 10, 1).reason).toMatch(/side/);
    expect(checkSize(20001, 20001, 1).reason).toMatch(/megapixels/);
    expect(checkSize(20000, 20000, 1).pixels).toBe(MAX_PIXELS);
    expect(maxScale(40000, 100)).toBe(0);
  });
});
