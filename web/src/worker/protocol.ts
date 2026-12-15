// Messages between the app and the schema worker. Every request has an id; the reply carries the same id.

import type { Schema, Style } from "../model";

export interface Requests {
  /** Parse a schema and lay out a diagram from a stored layout (or automatically). */
  load: {
    args: { text: string; layout: string; diagram: string };
    result: { schema: Schema; tables: Uint32Array; positions: Float64Array; timings: Record<string, number> };
  };
  /** Auto-arrange the loaded schema's diagram. */
  arrange: {
    args: { diagram: string; style: Style; sizes?: Float64Array };
    result: { positions: Float64Array };
  };
  format: { args: { text: string }; result: { text: string } };
}

export type Op = keyof Requests;

export interface RequestMessage<K extends Op = Op> {
  id: number;
  op: K;
  args: Requests[K]["args"];
}

export type ReplyMessage =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };
