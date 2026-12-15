import { describe, expect, it } from "vitest";
import { type FileSaveState, type SaveBody, createFileSaver } from "./fileSaver";

/** A manual clock: timers fire when `tick` passes them. */
function setup(save: (body: SaveBody) => Promise<void>) {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const states: FileSaveState[] = [];
  const saver = createFileSaver({
    textDelay: 1500,
    layoutDelay: 800,
    save,
    isConflict: (e) => e instanceof Error && e.message === "conflict",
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

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("file saver", () => {
  it("debounces text for 1500 ms and reads it lazily", async () => {
    const sent: SaveBody[] = [];
    let reads = 0;
    let doc = "a";
    const { saver, tick, states } = setup(async (b) => void sent.push(b));
    const get = () => (reads++, doc);
    saver.scheduleText(get);
    tick(1000);
    doc = "ab";
    saver.scheduleText(get);
    tick(1000);
    expect(sent).toEqual([]);
    tick(600);
    await settle();
    expect(sent).toEqual([{ text: "ab" }]);
    expect(reads).toBe(1);
    expect(states).toEqual(["dirty", "dirty", "saving", "saved"]);
  });

  it("merges text and layout into one save", async () => {
    const sent: SaveBody[] = [];
    const { saver, tick } = setup(async (b) => void sent.push(b));
    saver.scheduleText(() => "t");
    tick(500);
    saver.scheduleLayout("l1");
    saver.scheduleLayout("l2");
    tick(900); // a layout alone would have fired by now; the text timer (1500 from the edit) decides
    expect(sent).toEqual([]);
    tick(200);
    await settle();
    expect(sent).toEqual([{ text: "t", layout: "l2" }]);
  });

  it("sends a layout alone after 800 ms", async () => {
    const sent: SaveBody[] = [];
    const { saver, tick } = setup(async (b) => void sent.push(b));
    saver.scheduleLayout("l");
    tick(799);
    expect(sent).toEqual([]);
    tick(1);
    await settle();
    expect(sent).toEqual([{ layout: "l" }]);
  });

  it("serializes: changes queued during a save go in the next one", async () => {
    const order: string[] = [];
    const { saver, tick } = setup(async (b) => {
      order.push(`start ${JSON.stringify(b)}`);
      await settle();
      order.push("end");
    });
    saver.scheduleText(() => "a");
    tick(1500);
    await Promise.resolve();
    saver.scheduleText(() => "b");
    await saver.flush();
    expect(order).toEqual(['start {"text":"a"}', "end", 'start {"text":"b"}', "end"]);
    expect(saver.unsaved).toBe(false);
  });

  it("flush sends at once", async () => {
    const sent: SaveBody[] = [];
    const { saver, timers } = setup(async (b) => void sent.push(b));
    saver.scheduleText(() => "x");
    saver.scheduleLayout("y");
    await saver.flush();
    expect(sent).toEqual([{ text: "x", layout: "y" }]);
    expect(timers.size).toBe(0);
    expect(saver.state).toBe("saved");
  });

  it("keeps the changes after a failure and retries with newer ones", async () => {
    let fail = true;
    const sent: SaveBody[] = [];
    const { saver, states } = setup(async (b) => {
      if (fail) throw new Error("boom");
      sent.push(b);
    });
    saver.scheduleText(() => "a");
    saver.scheduleLayout("l");
    await saver.flush();
    expect(states.at(-1)).toBe("error");
    expect(saver.unsaved).toBe(true);
    fail = false;
    saver.scheduleText(() => "b");
    await saver.flush();
    expect(sent).toEqual([{ text: "b", layout: "l" }]);
  });

  it("stops at a conflict, keeps the changes, and resumes after the caller fixed the version", async () => {
    let conflict = true;
    const sent: SaveBody[] = [];
    const { saver, tick, states, timers } = setup(async (b) => {
      if (conflict) throw new Error("conflict");
      sent.push(b);
    });
    saver.scheduleText(() => "mine");
    tick(1500);
    await settle();
    expect(saver.conflicted).toBe(true);
    expect(saver.state).toBe("conflict");
    // further edits are kept but nothing is sent or scheduled
    saver.scheduleText(() => "mine 2");
    saver.scheduleLayout("l");
    expect(timers.size).toBe(0);
    await saver.flush();
    expect(sent).toEqual([]);
    conflict = false;
    await saver.resume();
    expect(sent).toEqual([{ text: "mine 2", layout: "l" }]);
    expect(saver.conflicted).toBe(false);
    expect(states.at(-1)).toBe("saved");
  });

  it("discard drops the changes and the conflict", async () => {
    const sent: SaveBody[] = [];
    let conflict = true;
    const { saver, tick } = setup(async (b) => {
      if (conflict) throw new Error("conflict");
      sent.push(b);
    });
    saver.scheduleText(() => "mine");
    tick(1500);
    await settle();
    saver.discard();
    conflict = false;
    expect(saver.unsaved).toBe(false);
    expect(saver.state).toBe("idle");
    await saver.flush();
    expect(sent).toEqual([]);
    saver.scheduleLayout("l");
    await saver.flush();
    expect(sent).toEqual([{ layout: "l" }]);
  });

  it("takePending hands the changes over for a keepalive send", () => {
    const { saver, timers } = setup(async () => {});
    saver.scheduleText(() => "t");
    saver.scheduleLayout("l");
    expect(saver.takePending()).toEqual({ text: "t", layout: "l" });
    expect(saver.takePending()).toBeNull();
    expect(timers.size).toBe(0);
  });
});
