// Promise-based client of the schema worker.

import type { Schema } from "../model";
import type { Op, ReplyMessage, RequestMessage, Requests } from "./protocol";

export class SchemaWorker {
  private worker: Worker;
  private next = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker = new Worker(new URL("./schema.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e: MessageEvent<ReplyMessage>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error));
    };
  }

  call<K extends Op>(op: K, args: Requests[K]["args"]): Promise<Requests[K]["result"]> {
    const id = this.next++;
    const msg: RequestMessage<K> = { id, op, args };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage(msg);
    });
  }

  terminate() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error("worker terminated"));
    this.pending.clear();
  }
}

/** Parses the model JSON returned by `load`; also returns how long it took in ms. */
export function parseModel(json: string): { schema: Schema; json: number } {
  const t0 = performance.now();
  const schema = JSON.parse(json) as Schema;
  return { schema, json: performance.now() - t0 };
}
