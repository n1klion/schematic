import { describe, expect, it } from "vitest";
import { Instances, LINE_WORDS } from "../render/scene";
import { relatedSlots } from "./focus";

/** Lines between slots, as `[a, b]` pairs. */
function lines(pairs: [number, number][]): Instances {
  const l = new Instances(LINE_WORDS);
  for (const [a, b] of pairs) {
    const i = l.push();
    l.u32[i] = a;
    l.u32[i + 2] = b;
  }
  return l;
}

describe("relatedSlots", () => {
  const l = lines([
    [0, 1],
    [1, 2],
    [3, 3],
    [4, 0],
  ]);

  it("is empty without a selection", () => {
    expect(relatedSlots(l, new Set(), null).size).toBe(0);
    expect(relatedSlots(null, new Set([0]), null).size).toBe(0);
  });

  it("returns the unselected neighbors of the selection through lines of either direction", () => {
    expect(relatedSlots(l, new Set([0]), null)).toEqual(new Set([1, 4]));
    expect(relatedSlots(l, new Set([1]), null)).toEqual(new Set([0, 2]));
  });

  it("does not count selected tables or self references", () => {
    expect(relatedSlots(l, new Set([0, 1]), null)).toEqual(new Set([2, 4]));
    expect(relatedSlots(l, new Set([3]), null).size).toBe(0);
    expect(relatedSlots(l, new Set([0, 1, 2, 3, 4]), null).size).toBe(0);
  });

  it("uses the two tables of a selected relationship", () => {
    expect(relatedSlots(l, new Set(), 1)).toEqual(new Set([1, 2]));
    expect(relatedSlots(l, new Set(), -1).size).toBe(0);
  });
});
