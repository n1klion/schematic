// Request handlers of the schema worker. Kept free of worker globals so tests can run them directly.

import { Document, exportMongoose, exportSql, format } from "../wasm/pkg/schematic_wasm.js";
import type { Op, Requests } from "./protocol";

export type Handlers = { [K in Op]: (args: Requests[K]["args"]) => Requests[K]["result"] };

export function createHandlers(): Handlers {
  let doc: Document | null = null;
  return {
    load({ text }) {
      const t0 = performance.now();
      doc?.free();
      doc = new Document(text);
      const t1 = performance.now();
      const modelJson = doc.modelJson();
      const t2 = performance.now();
      return { modelJson, timings: { parse: t1 - t0, model: t2 - t1 } };
    },
    parse({ text }) {
      const other = new Document(text);
      try {
        return { modelJson: other.modelJson() };
      } finally {
        other.free();
      }
    },
    place({ layout, diagram, sizes }) {
      if (!doc) throw new Error("no schema loaded");
      const name = doc.diagramTables(diagram) !== undefined ? diagram : "";
      return { diagram: name, tables: doc.diagramTables(name)!, positions: doc.resolve(layout, name, sizes) };
    },
    arrange({ diagram, style, sizes }) {
      if (!doc) throw new Error("no schema loaded");
      return { positions: doc.arrange(diagram, style, sizes) };
    },
    store({ layout, diagram, positions }) {
      if (!doc) throw new Error("no schema loaded");
      return { layout: doc.storePositions(layout, diagram, positions) };
    },
    format({ text }) {
      return { text: format(text) };
    },
    exportText({ text, format, db }) {
      const json = (format === "sql" ? exportSql : exportMongoose)(text, db ?? null);
      return JSON.parse(json) as Requests["exportText"]["result"];
    },
  };
}
