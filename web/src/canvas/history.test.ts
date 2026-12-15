import { describe, expect, it } from "vitest";
import { History, MAX_HISTORY, type Move } from "./history";

const move = (slot: number, from: number, to: number): Move => ({
  slots: [slot],
  from: new Float32Array([from, from]),
  to: new Float32Array([to, to]),
});

describe("History", () => {
  it("undoes and redoes in order", () => {
    const h = new History();
    const a = move(0, 0, 1);
    const b = move(1, 0, 2);
    h.push(a);
    h.push(b);
    expect(h.undo()).toBe(b);
    expect(h.undo()).toBe(a);
    expect(h.undo()).toBeNull();
    expect(h.redo()).toBe(a);
    expect(h.redo()).toBe(b);
    expect(h.redo()).toBeNull();
  });

  it("clears redo on push", () => {
    const h = new History();
    h.push(move(0, 0, 1));
    h.undo();
    expect(h.canRedo).toBe(true);
    h.push(move(0, 0, 5));
    expect(h.canRedo).toBe(false);
  });

  it("keeps at most MAX_HISTORY entries", () => {
    const h = new History();
    for (let i = 0; i < MAX_HISTORY + 10; i++) h.push(move(i, 0, 1));
    let n = 0;
    let last: Move | null = null;
    for (let m = h.undo(); m; m = h.undo()) {
      n++;
      last = m;
    }
    expect(n).toBe(MAX_HISTORY);
    expect(last?.slots).toEqual([10]);
  });

  it("merges moves of the same slots", () => {
    const h = new History();
    h.push(move(0, 0, 1));
    h.push(move(0, 1, 2), true);
    h.push(move(3, 0, 1), true);
    expect(h.undo()?.slots).toEqual([3]);
    const m = h.undo()!;
    expect([...m.from, ...m.to]).toEqual([0, 0, 2, 2]);
    expect(h.undo()).toBeNull();
  });

  it("clear empties both stacks", () => {
    const h = new History();
    h.push(move(0, 0, 1));
    h.undo();
    h.clear();
    expect(h.canUndo || h.canRedo).toBe(false);
  });

  it("keeps an arrange as its own undoable step, even over the same slots", () => {
    const h = new History();
    const nudge = move(0, 0, 1);
    const arrange: Move = { ...move(0, 1, 50), arrange: true };
    h.push(nudge);
    h.push(arrange, true);
    h.push(move(0, 50, 51), true);
    expect(h.undo()?.to[0]).toBe(51);
    expect(h.undo()).toBe(arrange);
    expect(h.undo()).toBe(nudge);
    expect(h.undo()).toBeNull();
  });

  it("redoes an undone arrange with its flag and positions", () => {
    const h = new History();
    const arrange: Move = { slots: [0, 1], from: new Float32Array([0, 0, 5, 5]), to: new Float32Array([9, 9, 1, 1]), arrange: true };
    h.push(arrange);
    expect(h.undo()).toBe(arrange);
    expect(h.canRedo).toBe(true);
    const again = h.redo()!;
    expect(again.arrange).toBe(true);
    expect(Array.from(again.to)).toEqual([9, 9, 1, 1]);
    expect(h.canUndo).toBe(true);
  });
});
