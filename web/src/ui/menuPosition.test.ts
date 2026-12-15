import { describe, expect, it } from "vitest";
import { clampMenu } from "./menuPosition";

describe("clampMenu", () => {
  it("keeps a menu that fits where it was opened", () => {
    expect(clampMenu(100, 50, 180, 30, 1000, 800)).toEqual({ left: 100, top: 50 });
  });
  it("moves it left and up when it would overflow", () => {
    expect(clampMenu(950, 790, 180, 30, 1000, 800)).toEqual({ left: 816, top: 766 });
  });
  it("never goes above or left of the margin", () => {
    expect(clampMenu(-5, -5, 180, 30, 1000, 800)).toEqual({ left: 4, top: 4 });
    expect(clampMenu(0, 0, 2000, 2000, 1000, 800)).toEqual({ left: 4, top: 4 });
  });
});
