import { describe, expect, it } from "vitest";
import { Grid } from "./grid";

describe("Grid", () => {
  it("returns the topmost slot at a point", () => {
    const g = new Grid();
    g.update(0, 0, 0, 100, 100);
    g.update(1, 50, 50, 100, 100);
    expect(g.query(75, 75)).toBe(1);
    expect(g.query(10, 10)).toBe(0);
    expect(g.query(500, 500)).toBeNull();
  });

  it("prefers slots in top, later ones first", () => {
    const g = new Grid();
    g.update(0, 0, 0, 100, 100);
    g.update(1, 0, 0, 100, 100);
    g.update(2, 0, 0, 100, 100);
    expect(g.query(5, 5, [0])).toBe(0);
    expect(g.query(5, 5, [0, 1])).toBe(1);
    expect(g.query(5, 5, [1, 0])).toBe(0);
  });

  it("finds slots intersecting a rect, ascending", () => {
    const g = new Grid();
    g.update(0, 0, 0, 100, 100);
    g.update(1, 2000, 0, 100, 100);
    g.update(2, 90, 90, 100, 100);
    expect(g.queryRect(95, 95, 50, 50)).toEqual([0, 2]);
    expect(g.queryRect(-10, -10, 3000, 10)).toEqual([0, 1]);
    expect(g.queryRect(300, 300, 400, 400)).toEqual([]);
  });

  it("moves a slot between cells", () => {
    const g = new Grid(512);
    g.update(0, 0, 0, 100, 100);
    g.update(0, 5000, -3000, 100, 100);
    expect(g.query(10, 10)).toBeNull();
    expect(g.query(5050, -2950)).toBe(0);
    expect(g.queryRect(0, 0, 200, 200)).toEqual([]);
    expect(g.queryRect(4900, -3100, 5200, -2900)).toEqual([0]);
  });

  it("handles rects spanning several cells", () => {
    const g = new Grid(512);
    g.update(0, 100, 100, 2000, 1500);
    expect(g.query(2000, 1500)).toBe(0);
    expect(g.query(1100, 900)).toBe(0);
    expect(g.queryRect(1500, 1500, 1600, 1600)).toEqual([0]);
    g.update(0, 0, 0, 10, 10);
    expect(g.query(2000, 1500)).toBeNull();
  });

  it("works with negative coordinates and huge queries", () => {
    const g = new Grid(512);
    g.update(0, -1000, -1000, 100, 100);
    expect(g.query(-950, -950)).toBe(0);
    expect(g.queryRect(-1e6, -1e6, 1e6, 1e6)).toEqual([0]);
  });
});
