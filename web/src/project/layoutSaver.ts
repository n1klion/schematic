// Debounced, serialized saving of layout JSON. Pure: the timer and the save call are injected, so it is testable.

export type SaveState = "idle" | "saving" | "saved" | "error";

export interface LayoutSaverOptions {
  /** Quiet period before a save, ms. */
  delay?: number;
  /** Sends the layout; rejects on failure. Called one at a time, in order. */
  save: (layout: string) => Promise<void>;
  onState?: (state: SaveState, error?: unknown) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface LayoutSaver {
  /** Queues a layout; only the latest one in the quiet period is sent (trailing debounce). */
  schedule(layout: string): void;
  /** Sends the queued layout now and resolves when nothing is queued or in flight. Never rejects. */
  flush(): Promise<void>;
  /** Takes the queued layout out (and stops the timer), for a last synchronous send on `pagehide`. */
  takePending(): string | null;
  /** Drops the queued layout. */
  cancel(): void;
  readonly hasPending: boolean;
}

export function createLayoutSaver(o: LayoutSaverOptions): LayoutSaver {
  const delay = o.delay ?? 800;
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let pending: string | null = null;
  let timer: unknown = null;
  let running: Promise<void> | null = null;

  const stopTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const run = (): Promise<void> => {
    if (running) return running;
    running = (async () => {
      try {
        while (pending !== null) {
          const layout = pending;
          pending = null;
          o.onState?.("saving");
          try {
            await o.save(layout);
          } catch (e) {
            pending = null;
            o.onState?.("error", e);
            return;
          }
          if (pending === null) o.onState?.("saved");
        }
      } finally {
        running = null;
      }
    })();
    return running;
  };

  return {
    schedule(layout) {
      pending = layout;
      stopTimer();
      timer = setTimer(() => {
        timer = null;
        void run();
      }, delay);
    },
    async flush() {
      stopTimer();
      if (pending !== null) await run();
      else if (running) await running;
    },
    takePending() {
      stopTimer();
      const p = pending;
      pending = null;
      return p;
    },
    cancel() {
      stopTimer();
      pending = null;
    },
    get hasPending() {
      return pending !== null;
    },
  };
}
