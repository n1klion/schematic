import { describe, expect, it } from "vitest";
import { copyTile, unpremultiply } from "./raster";
import { planTiles } from "./tiling";

describe("copyTile", () => {
  it("flips the bottom-up rows of a tile into place in the strip", () => {
    // A 4 x 2 picture cut into two 2-px-wide tiles; the pixel value is its (x, y) in the picture.
    const plan = planTiles(4, 2, 1, 2, 2);
    expect(plan.tiles).toHaveLength(2);
    const strip = new Uint8Array(4 * 2 * 4);
    for (const t of plan.tiles) {
      const tile = new Uint8Array(t.pw * t.ph * 4);
      // GL order: the picture's last row first.
      for (let gy = 0; gy < t.ph; gy++) {
        for (let x = 0; x < t.pw; x++) tile.set([t.px + x, t.ph - 1 - gy, 0, 255], (gy * t.pw + x) * 4);
      }
      copyTile(tile, t, strip, plan.width, false);
    }
    for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) expect([...strip.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)]).toEqual([x, y, 0, 255]);
  });

  it("crops edge tiles: only the visible part is copied", () => {
    const plan = planTiles(3, 3, 1, 2, 2);
    const strip = new Uint8Array(3 * 2 * 4);
    const t = plan.tiles[1]!; // right column of the first strip: 1 px wide
    expect([t.px, t.pw, t.ph]).toEqual([2, 1, 2]);
    copyTile(new Uint8Array(t.pw * t.ph * 4).fill(9), t, strip, plan.width, false);
    expect(strip[(0 * 3 + 2) * 4]).toBe(9);
    expect(strip[(0 * 3 + 1) * 4]).toBe(0);
  });
});

describe("unpremultiply", () => {
  it("restores color from premultiplied alpha and leaves opaque and empty pixels", () => {
    const px = new Uint8Array([50, 25, 0, 100, 10, 20, 30, 255, 0, 0, 0, 0]);
    unpremultiply(px);
    expect([...px.subarray(0, 4)]).toEqual([128, 64, 0, 100]);
    expect([...px.subarray(4, 8)]).toEqual([10, 20, 30, 255]);
    expect([...px.subarray(8)]).toEqual([0, 0, 0, 0]);
  });
});
