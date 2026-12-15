import { describe, expect, it } from "vitest";
import { LOOP_LIFT, MIN_OFFSET, SIDE_GAP, bezierAt, distanceToCurve, lineControlPoints } from "./lineGeometry";

const box = (x: number, y: number, w = 100) => ({ x, y, w });

describe("lineControlPoints", () => {
  it("leaves through facing edges when tables are side by side", () => {
    const c = lineControlPoints(box(0, 0), box(300, 50), 15, 35, false);
    expect(c.slice(0, 2)).toEqual([100, 15]); // right edge of A
    expect(c.slice(6)).toEqual([300, 85]); // left edge of B
    expect(c[2]).toBe(100 + Math.max(MIN_OFFSET, 0.4 * 200));
    expect(c[4]).toBe(300 - Math.max(MIN_OFFSET, 0.4 * 200));
  });

  it("mirrors when B is to the left of A", () => {
    const c = lineControlPoints(box(300, 0), box(0, 0), 15, 15, false);
    expect(c[0]).toBe(300); // left edge of A
    expect(c[6]).toBe(100); // right edge of B
    expect(c[2]).toBeLessThan(c[0]!);
    expect(c[4]).toBeGreaterThan(c[6]!);
  });

  it("uses the right edges when tables overlap horizontally", () => {
    const c = lineControlPoints(box(0, 0), box(50, 200), 15, 15, false);
    expect(c[0]).toBe(100);
    expect(c[6]).toBe(150);
    expect(c[2]).toBeGreaterThan(c[0]!);
    expect(c[4]).toBeGreaterThan(c[6]!);
  });

  it("treats a gap smaller than SIDE_GAP as overlapping", () => {
    const c = lineControlPoints(box(0, 0), box(100 + SIDE_GAP, 0), 15, 15, false);
    expect(c[6]).toBe(100 + SIDE_GAP + 100); // not side by side: exits through B's right edge
  });

  it("bulges a self-reference", () => {
    const c = lineControlPoints(box(0, 0), box(0, 0), 15, 55, true);
    expect(c[3]).toBe(15 - LOOP_LIFT);
    expect(c[5]).toBe(55 + LOOP_LIFT);
  });
});

describe("distanceToCurve", () => {
  const c = lineControlPoints(box(0, 0), box(300, 0), 15, 15, false);

  it("evaluates the endpoints and the midpoint", () => {
    expect(bezierAt(c, 0)).toEqual([100, 15]);
    expect(bezierAt(c, 1)).toEqual([300, 15]);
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
