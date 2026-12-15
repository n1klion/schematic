// Messages between the app and the schema worker. Every request has an id; the reply carries the same id.

import type { Diagnostic, Style } from "../model";

export interface Requests {
  /** Parse a schema. The model is returned as JSON text (see `parseModel`): a string transfers far faster than the
   * parsed object, which would be structured-cloned. */
  load: {
    args: { text: string };
    result: { modelJson: string; timings: Record<string, number> };
  };
  /** Parse a schema without replacing the one `load` made (the base of a proposal): only the model. */
  parse: {
    args: { text: string };
    result: { modelJson: string };
  };
  /** Tables of a diagram (the main one if `diagram` is unknown) and their positions from a stored layout; tables
   * without a stored position are placed automatically. `sizes`: `[w, h]` per schema table. */
  place: {
    args: { layout: string; diagram: string; sizes?: Float64Array };
    result: { diagram: string; tables: Uint32Array; positions: Float64Array };
  };
  /** Auto-arrange the loaded schema's diagram. */
  arrange: {
    args: { diagram: string; style: Style; sizes?: Float64Array };
    result: { positions: Float64Array };
  };
  /** The layout JSON with new positions for a diagram; `positions` has `[x, y]` for every table of the diagram, in the
   * order `place` returned them. */
  store: {
    args: { layout: string; diagram: string; positions: Float64Array };
    result: { layout: string };
  };
  format: { args: { text: string }; result: { text: string } };
  /** SQL DDL (`sql`) or Mongoose schemas (`mongoose`) of a schema text. `output` is null and `error` set when the export
   * cannot run (an unknown database, or one of the wrong engine); a text with errors is still exported. */
  exportText: {
    args: { text: string; format: "sql" | "mongoose"; db?: string };
    result: { output: string | null; diagnostics: Diagnostic[]; error: string | null };
  };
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
