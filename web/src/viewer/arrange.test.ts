import { describe, expect, it } from "vitest";
import { ARRANGE_STYLES, arrangeMenuState, isArrangeShortcut } from "./arrange";

const base = { tables: 10, selected: 0, selectionOnly: false, saves: true };

describe("arrangeMenuState", () => {
  it("is disabled without tables", () => {
    expect(arrangeMenuState({ ...base, tables: 0 }).enabled).toBe(false);
    expect(arrangeMenuState(base).enabled).toBe(true);
  });

  it("offers the selection only with two or more selected tables", () => {
    expect(arrangeMenuState({ ...base, selected: 0 }).canSelect).toBe(false);
    expect(arrangeMenuState({ ...base, selected: 1 }).canSelect).toBe(false);
    expect(arrangeMenuState({ ...base, selected: 2 }).canSelect).toBe(true);
    expect(arrangeMenuState({ ...base, tables: 0, selected: 2 }).canSelect).toBe(false);
  });

  it("arranges the selection only when asked to and possible", () => {
    expect(arrangeMenuState({ ...base, selected: 3 }).scope).toBe("all");
    expect(arrangeMenuState({ ...base, selected: 3, selectionOnly: true }).scope).toBe("selection");
    // The toggle stays on, but a selection of one falls back to the whole diagram.
    expect(arrangeMenuState({ ...base, selected: 1, selectionOnly: true }).scope).toBe("all");
  });

  it("says when nothing is saved", () => {
    expect(arrangeMenuState(base).hint).toBeNull();
    expect(arrangeMenuState({ ...base, saves: false }).hint).toMatch(/not saved/);
  });

  it("lists the three styles", () => {
    expect(ARRANGE_STYLES.map((s) => s.style)).toEqual(["left_to_right", "pipeline", "compact"]);
  });
});

describe("isArrangeShortcut", () => {
  const key = (o: Partial<KeyboardEvent>) => ({ code: "KeyL", metaKey: false, ctrlKey: false, shiftKey: true, altKey: false, ...o });
  it("is Shift+Cmd/Ctrl+L", () => {
    expect(isArrangeShortcut(key({ metaKey: true }))).toBe(true);
    expect(isArrangeShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isArrangeShortcut(key({}))).toBe(false);
    expect(isArrangeShortcut(key({ metaKey: true, shiftKey: false }))).toBe(false);
    expect(isArrangeShortcut(key({ metaKey: true, altKey: true }))).toBe(false);
    expect(isArrangeShortcut(key({ metaKey: true, code: "KeyK" }))).toBe(false);
  });
});
