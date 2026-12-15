import { describe, expect, it } from "vitest";
import { ARRANGE_MS, easeOutCubic, fitCamera, interpolate, lerpCamera, progress } from "./animate";

describe("easeOutCubic", () => {
  it("runs from 0 to 1, fast first, and clamps", () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5);
    expect(easeOutCubic(-3)).toBe(0);
    expect(easeOutCubic(7)).toBe(1);
    let last = -1;
    for (let t = 0; t <= 1; t += 0.05) {
      const v = easeOutCubic(t);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });

  it("progress follows the elapsed time over the duration", () => {
    expect(progress(0)).toBe(0);
    expect(progress(ARRANGE_MS)).toBe(1);
    expect(progress(ARRANGE_MS * 2)).toBe(1);
    expect(progress(ARRANGE_MS / 2)).toBe(easeOutCubic(0.5));
    expect(progress(10, 0)).toBe(1);
  });
});

describe("interpolate", () => {
  const from = new Float32Array([0, 100, -50, 10]);
  const to = new Float32Array([100, 0, 50, 10]);

  it("blends positions and ends exactly on the target", () => {
    const out = new Float32Array(4);
    expect(Array.from(interpolate(from, to, 0, out))).toEqual([0, 100, -50, 10]);
    expect(Array.from(interpolate(from, to, 0.5, out))).toEqual([50, 50, 0, 10]);
    expect(Array.from(interpolate(from, to, 1, out))).toEqual([100, 0, 50, 10]);
  });

  it("writes into the given array", () => {
    const out = new Float32Array(4);
    expect(interpolate(from, to, 0.25, out)).toBe(out);
  });
});

describe("camera helpers", () => {
  it("blends cameras and lands on the target", () => {
    const a = { x: 0, y: 0, zoom: 1 };
    const b = { x: 100, y: -100, zoom: 4 };
    expect(lerpCamera(a, b, 0)).toEqual(a);
    expect(lerpCamera(a, b, 1)).toBe(b);
    const mid = lerpCamera(a, b, 0.5);
    expect(mid.x).toBe(50);
    expect(mid.y).toBe(-50);
    expect(mid.zoom).toBeCloseTo(2);
  });

  it("fits bounds in the viewport within the zoom limits", () => {
    const c = fitCamera({ x0: 0, y0: 0, x1: 1000, y1: 500 }, 1000, 1000, { minZoom: 0.02, maxZoom: 1, pad: 0 });
    expect(c.zoom).toBe(1);
    expect(c.x).toBe(0);
    expect(c.y).toBe(-250);
    const wide = fitCamera({ x0: 0, y0: 0, x1: 10000, y1: 100 }, 1000, 500, { minZoom: 0.02, maxZoom: 1, pad: 0 });
    expect(wide.zoom).toBeCloseTo(0.1);
    const tiny = fitCamera({ x0: 0, y0: 0, x1: 1, y1: 1 }, 1000, 500, { minZoom: 0.02, maxZoom: 1, pad: 0 });
    expect(tiny.zoom).toBe(1);
    const huge = fitCamera({ x0: 0, y0: 0, x1: 1e6, y1: 1e6 }, 1000, 500, { minZoom: 0.02, maxZoom: 1, pad: 0 });
    expect(huge.zoom).toBe(0.02);
  });
});
