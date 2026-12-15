import { describe, expect, it } from "vitest";
import {
  FACING_MIN,
  SAME_SIDE_MIN,
  SELF_REACH,
  SELF_REACH_K,
  SIDE_GAP,
  STUB,
  bezierAt,
  distanceToCurve,
  lineControlPoints,
  lineScale,
  lineShape,
} from "./lineGeometry";

const box = (x: number, y: number, w = 100) => ({ x, y, w });

describe("lineShape", () => {
  it("leaves through facing edges with a horizontal stub when tables are side by side", () => {
    const g = lineShape(box(0, 0), box(300, 50), 15, 35, false);
    expect(g.from).toEqual([100, 15]); // right edge of A
    expect(g.to).toEqual([300, 85]); // left edge of B
    expect(g.cp.slice(0, 2)).toEqual([100 + STUB, 15]); // the curve starts after the stub
    expect(g.cp.slice(6)).toEqual([300 - STUB, 85]);
    const dx = 300 - STUB - (100 + STUB);
    expect(g.cp[2]).toBe(100 + STUB + Math.max(FACING_MIN, 0.5 * dx));
    expect(g.cp[4]).toBe(300 - STUB - Math.max(FACING_MIN, 0.5 * dx));
    expect(g.cp[3]).toBe(15); // horizontal tangents
    expect(g.cp[5]).toBe(85);
  });

  it("mirrors when B is to the left of A", () => {
    const g = lineShape(box(300, 0), box(0, 0), 15, 15, false);
    expect(g.from[0]).toBe(300); // left edge of A
    expect(g.to[0]).toBe(100); // right edge of B
    expect([g.sA, g.sB]).toEqual([-1, 1]);
    expect(g.cp[2]).toBeLessThan(g.cp[0]!);
    expect(g.cp[4]).toBeGreaterThan(g.cp[6]!);
  });

  it("makes a C-curve on the right when overlapping tables have A right of B's center", () => {
    const g = lineShape(box(50, 0), box(0, 200), 15, 15, false);
    expect([g.sA, g.sB]).toEqual([1, 1]);
    expect(g.from[0]).toBe(150);
    expect(g.to[0]).toBe(100);
    expect(g.cp[0]).toBe(150 + STUB);
    expect(g.cp[6]).toBe(100 + STUB);
    const reach = Math.max(SAME_SIDE_MIN, Math.abs(g.cp[6]! - g.cp[0]!) + 50);
    expect(g.cp[2]).toBe(g.cp[0]! + reach);
    expect(g.cp[4]).toBe(g.cp[6]! + reach);
  });

  it("uses the left edges when A's center is left of B's", () => {
    const g = lineShape(box(0, 0), box(50, 200), 15, 15, false);
    expect([g.sA, g.sB]).toEqual([-1, -1]);
    expect(g.from[0]).toBe(0);
    expect(g.to[0]).toBe(50);
    expect(g.cp[2]).toBeLessThan(g.cp[0]!);
  });

  it("treats a gap smaller than SIDE_GAP as overlapping", () => {
    const g = lineShape(box(0, 0), box(100 + SIDE_GAP, 0), 15, 15, false);
    expect([g.sA, g.sB]).toEqual([-1, -1]);
  });

  it("scales the stub with k", () => {
    expect(lineScale(1)).toBe(1);
    expect(lineScale(0.25)).toBe(2);
    const g = lineShape(box(0, 0), box(300, 0), 15, 15, false, 2);
    expect(g.cp[0]).toBe(100 + 2 * STUB);
    expect(g.stub).toBe(2 * STUB);
  });

  it("bows a self-reference out on the right in proportion to the row distance", () => {
    const g = lineShape(box(0, 0), box(0, 0), 15, 55, true);
    const reach = SELF_REACH + SELF_REACH_K * 40;
    expect(g.from).toEqual([100, 15]);
    expect(g.to).toEqual([100, 55]);
    expect(g.cp).toEqual([100 + STUB, 15, 100 + reach, 15, 100 + reach, 55, 100 + STUB, 55]);
  });

  it("exposes the curve through lineControlPoints", () => {
    expect(lineControlPoints(box(0, 0), box(300, 50), 15, 35, false)).toEqual(lineShape(box(0, 0), box(300, 50), 15, 35, false).cp);
  });
});

describe("distanceToCurve", () => {
  const c = lineControlPoints(box(0, 0), box(300, 0), 15, 15, false);

  it("evaluates the endpoints and the midpoint", () => {
    expect(bezierAt(c, 0)).toEqual([100 + STUB, 15]);
    expect(bezierAt(c, 1)).toEqual([300 - STUB, 15]);
    expect(bezierAt(c, 0.5)[0]).toBeCloseTo(200);
  });

  it("is ~0 on the curve and grows with the offset", () => {
    expect(distanceToCurve(c, 200, 15)).toBeLessThan(0.01);
    expect(distanceToCurve(c, 200, 21)).toBeCloseTo(6, 1);
    expect(distanceToCurve(c, 150, 15)).toBeLessThan(0.01);
  });

  it("rejects far points early", () => {
    expect(distanceToCurve(c, 200, 500, 6)).toBe(Infinity);
    expect(distanceToCurve(c, 900, 15, 6)).toBe(Infinity);
  });
});
