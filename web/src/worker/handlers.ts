// Request handlers of the schema worker. Kept free of worker globals so tests can run them directly.

import { Document, format } from "../wasm/pkg/schematic_wasm.js";
import type { Schema } from "../model";
import type { Op, Requests } from "./protocol";

export type Handlers = { [K in Op]: (args: Requests[K]["args"]) => Requests[K]["result"] };

export function createHandlers(): Handlers {
  let doc: Document | null = null;
  return {
    load({ text, layout, diagram }) {
      const t0 = performance.now();
      doc?.free();
      doc = new Document(text);
      const t1 = performance.now();
      const schema = JSON.parse(doc.modelJson()) as Schema;
      const t2 = performance.now();
      const known = doc.diagramTables(diagram) !== undefined;
      const name = known ? diagram : "";
      const tables = doc.diagramTables(name)!;
      const positions = doc.resolve(layout, name, undefined);
      const t3 = performance.now();
      return { schema, tables, positions, timings: { parse: t1 - t0, model: t2 - t1, layout: t3 - t2 } };
    },
    arrange({ diagram, style, sizes }) {
      if (!doc) throw new Error("no schema loaded");
      return { positions: doc.arrange(diagram, style, sizes) };
    },
    format({ text }) {
      return { text: format(text) };
    },
  };
}
