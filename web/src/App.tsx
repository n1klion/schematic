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

  useEffect(() => {
    const view = new View(canvasRef.current!);
    viewRef.current = view;
    Object.assign(window, { schematic: { view, bench: (opts?: object) => bench(view, opts) } });
    return () => view.dispose();
  }, []);

  useEffect(() => {
    let cancelled = false;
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
        {error && <span className="error">{error}</span>}
      </header>
      <canvas ref={canvasRef} className="diagram" />
    </div>
  );
}
