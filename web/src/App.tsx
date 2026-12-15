import { useEffect, useRef, useState } from "react";
import { SchemaWorker, parseModel } from "./worker/client";
import { examples } from "./examples";
import type { Schema } from "./model";
import { View } from "./canvas/view";
import { measureTables } from "./render/scene";
import { bench } from "./canvas/bench";

// One worker per tab; it lives as long as the page.
const worker = new SchemaWorker();

const src = new URLSearchParams(location.search).get("src");

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View | null>(null);
  const [name, setName] = useState(src ?? "shop-postgres");
  const [schema, setSchema] = useState<Schema | null>(null);
  const [timings, setTimings] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [selectedCount, setSelectedCount] = useState(0);
  // The stored layout (JSON) of the shown diagram; the ref mirrors it for the view callbacks.
  const [, setLayoutJson] = useState("");
  const layout = useRef({ json: "", diagram: "", generation: 0 });

  useEffect(() => {
    const view = new View(canvasRef.current!);
    viewRef.current = view;
    view.onSelectionChange = (slots) => setSelectedCount(slots.length);
    view.onMoved = () => {
      const l = layout.current;
      const generation = l.generation;
      worker
        .call("store", { layout: l.json, diagram: l.diagram, positions: Float64Array.from(view.positions) })
        .then((r) => {
          if (generation !== layout.current.generation) return;
          layout.current.json = r.layout;
          setLayoutJson(r.layout);
        })
        .catch((e: Error) => setError(e.message));
    };
    Object.assign(window, { schematic: { view, bench: (opts?: object) => bench(view, opts) } });
    return () => view.dispose();
  }, []);

  useEffect(() => {
    let cancelled = false;
    layout.current = { json: "", diagram: "", generation: layout.current.generation + 1 };
    setLayoutJson("");
    (async () => {
      const t0 = performance.now();
      const text = name === src ? await (await fetch(src)).text() : (examples[name] ?? "");
      const t1 = performance.now();
      const { modelJson, timings } = await worker.call("load", { text });
      const t2 = performance.now();
      const { schema, json } = parseModel(modelJson);
      const view = viewRef.current!;
      const sizes = measureTables(schema, view.atlas);
      const t3 = performance.now();
      const placed = await worker.call("place", { layout: "", diagram: "", sizes });
      const t4 = performance.now();
      layout.current.diagram = placed.diagram;
      view.show(schema, placed.tables, sizes, placed.positions);
      const t5 = performance.now();
      if (cancelled) return;
      setSchema(schema);
      setTimings({ fetch: t1 - t0, ...timings, json, load: t2 - t1, measure: t3 - t2 - json, place: t4 - t3, scene: t5 - t4 });
      setError(null);
    })().catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [name]);

  return (
    <div className="app">
      <header>
        <strong>Schematic</strong>
        <select value={name} onChange={(e) => setName(e.target.value)}>
          {[...Object.keys(examples), ...(src ? [src] : [])].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        {schema && (
          <span className="muted" data-testid="stats">
            {schema.tables.length} tables · {schema.refs.length} refs · {schema.diagnostics.length} diagnostics ·{" "}
            {Object.entries(timings)
              .map(([k, v]) => `${k} ${v.toFixed(1)} ms`)
              .join(" · ")}
          </span>
        )}
        {selectedCount > 0 && <span data-testid="selection">{selectedCount} selected</span>}
        {error && <span className="error">{error}</span>}
      </header>
      <canvas ref={canvasRef} className="diagram" />
    </div>
  );
}
