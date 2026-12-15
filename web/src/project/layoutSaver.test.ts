import { describe, expect, it } from "vitest";
import { type SaveState, createLayoutSaver } from "./layoutSaver";

/** A manual clock: timers fire when `tick` passes them. */
function setup(save: (layout: string) => Promise<void>) {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const states: SaveState[] = [];
  const saver = createLayoutSaver({
    delay: 800,
    save,
    onState: (s) => states.push(s),
    setTimer: (fn, ms) => {
      timers.set(next, { at: now + ms, fn });
      return next++;
    },
    clearTimer: (id) => timers.delete(id as number),
  });
  const tick = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) {
      if (t.at <= now) {
        timers.delete(id);
        t.fn();
      }
    }
  };
  return { saver, tick, states, timers };
}

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

describe("layout saver", () => {
  it("debounces: only the last layout is sent, after the quiet period", async () => {
    const sent: string[] = [];
    const { saver, tick, states } = setup(async (l) => void sent.push(l));
    saver.schedule("a");
    tick(500);
    saver.schedule("b");
    tick(500);
    expect(sent).toEqual([]);
    tick(300);
    await flushMicrotasks();
    expect(sent).toEqual(["b"]);
    expect(states).toEqual(["saving", "saved"]);
  });

  it("flush sends at once and resolves after the save", async () => {
    const sent: string[] = [];
    const { saver, timers } = setup(async (l) => {
      await flushMicrotasks();
      sent.push(l);
    });
    saver.schedule("a");
    await saver.flush();
    expect(sent).toEqual(["a"]);
    expect(timers.size).toBe(0);
    expect(saver.hasPending).toBe(false);
  });

  it("serializes: a layout queued during a save is sent after it", async () => {
    const order: string[] = [];
    const { saver, tick } = setup(async (l) => {
      order.push(`start ${l}`);
      await flushMicrotasks();
      order.push(`end ${l}`);
    });
    saver.schedule("a");
    tick(800);
    await Promise.resolve();
    saver.schedule("b");
    await saver.flush();
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("reports a failure and keeps working", async () => {
    let fail = true;
    const sent: string[] = [];
    const { saver, states } = setup(async (l) => {
      if (fail) throw new Error("boom");
      sent.push(l);
    });
    saver.schedule("a");
    await saver.flush();
    expect(states).toEqual(["saving", "error"]);
    fail = false;
    saver.schedule("b");
    await saver.flush();
    expect(sent).toEqual(["b"]);
  });

  it("takePending hands the layout over for a keepalive send", () => {
    const { saver, timers } = setup(async () => {});
    saver.schedule("a");
    expect(saver.takePending()).toBe("a");
    expect(saver.takePending()).toBeNull();
    expect(timers.size).toBe(0);
  });

  it("cancel drops the queued layout", async () => {
    const sent: string[] = [];
    const { saver, tick } = setup(async (l) => void sent.push(l));
    saver.schedule("a");
    saver.cancel();
    tick(2000);
    await saver.flush();
    expect(sent).toEqual([]);
  });
});
