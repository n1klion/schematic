// One debounced, serialized saver for a file's text and layout. Both go into the same PUT, so `base_version` stays
// correct: a text save and a layout save never race. Pure: the timers and the save call are injected.

export type FileSaveState = "idle" | "dirty" | "saving" | "saved" | "error" | "conflict";

export interface SaveBody {
  text?: string;
  layout?: string;
}

export interface FileSaverOptions {
  /** Quiet period after the last text change, ms. */
  textDelay?: number;
  /** Quiet period after the last layout change (when no text is waiting), ms. */
  layoutDelay?: number;
  /** Sends the body; rejects on failure. Called one at a time, in order. */
  save: (body: SaveBody) => Promise<void>;
  /** True for the "changed elsewhere" error: saving stops until `resume` or `discard`. */
  isConflict?: (e: unknown) => boolean;
  onState?: (state: FileSaveState, error?: unknown) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface FileSaver {
  /** Queues the text. `get` is called only when the save is sent (reading a 10 MB document per keystroke is wasteful). */
  scheduleText(get: () => string): void;
  /** Queues a layout; the latest one wins. */
  scheduleLayout(layout: string): void;
  /** Sends what is queued now and resolves when nothing is in flight. Never rejects; does nothing after a conflict. */
  flush(): Promise<void>;
  /** Takes the queued changes out (and stops the timer), for a last synchronous send on `pagehide`. */
  takePending(): SaveBody | null;
  /** Drops the queued changes and the conflict (the file is being reloaded). */
  discard(): void;
  /** After a conflict was resolved by the caller (the new base version is set): sends the kept changes. */
  resume(): Promise<void>;
  readonly state: FileSaveState;
  /** Changes are queued or in flight. */
  readonly unsaved: boolean;
  readonly conflicted: boolean;
}

export function createFileSaver(o: FileSaverOptions): FileSaver {
  const textDelay = o.textDelay ?? 1500;
  const layoutDelay = o.layoutDelay ?? 800;
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let text: (() => string) | null = null;
  let layout: string | null = null;
  let timer: unknown = null;
  let running: Promise<void> | null = null;
  let halted = false;
  let state: FileSaveState = "idle";

  const set = (s: FileSaveState, err?: unknown) => {
    state = s;
    o.onState?.(s, err);
  };
  const stopTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const arm = (ms: number) => {
    stopTimer();
    timer = setTimer(() => {
      timer = null;
      void run();
    }, ms);
  };
  const pending = () => text !== null || layout !== null;

  const run = (): Promise<void> => {
    if (running) return running;
    running = (async () => {
      try {
        while (pending() && !halted) {
          const t = text;
          const l = layout;
          text = null;
          layout = null;
          set("saving");
          try {
            const body: SaveBody = {};
            if (t) body.text = t();
            if (l !== null) body.layout = l;
            await o.save(body);
          } catch (e) {
            // Keep the changes (unless newer ones came in meanwhile) so nothing typed is lost.
            if (text === null) text = t;
            if (layout === null) layout = l;
            if (o.isConflict?.(e)) {
              halted = true;
              set("conflict", e);
            } else set("error", e);
            return;
          }
          if (!pending()) set("saved");
        }
      } finally {
        running = null;
      }
    })();
    return running;
  };

  return {
    scheduleText(get) {
      text = get;
      if (halted) return;
      arm(textDelay);
      if (state !== "saving") set("dirty");
    },
    scheduleLayout(l) {
      layout = l;
      if (halted) return;
      // A queued text save carries the layout along; otherwise wait for the layout to settle.
      if (text === null || timer === null) arm(text === null ? layoutDelay : textDelay);
      if (state !== "saving") set("dirty");
    },
    async flush() {
      stopTimer();
      if (halted) return;
      if (pending()) await run();
      else if (running) await running;
    },
    takePending() {
      stopTimer();
      if (!pending() || halted) return null;
      const body: SaveBody = {};
      if (text) body.text = text();
      if (layout !== null) body.layout = layout;
      text = null;
      layout = null;
      return body;
    },
    discard() {
      stopTimer();
      text = null;
      layout = null;
      halted = false;
      set("idle");
    },
    async resume() {
      halted = false;
      if (pending()) await run();
      else set("idle");
    },
    get state() {
      return state;
    },
    get unsaved() {
      return pending() || running !== null;
    },
    get conflicted() {
      return halted;
    },
  };
}
