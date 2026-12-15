import { useEffect, useState } from "react";
import { SchemaWorker } from "./worker/client";
import { examples } from "./examples";
import type { Schema } from "./model";

// One worker per tab; it lives as long as the page.
const worker = new SchemaWorker();

export function App() {
  const [name, setName] = useState("analytics");
  const [schema, setSchema] = useState<Schema | null>(null);
  const [timings, setTimings] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    worker
      .call("load", { text: examples[name] ?? "", layout: "", diagram: "" })
      .then((r) => {
        setSchema(r.schema);
        setTimings(r.timings);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [name]);

  return (
    <div className="app">
      <header>
        <strong>Schematic</strong>
        <select value={name} onChange={(e) => setName(e.target.value)}>
          {Object.keys(examples).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        {schema && (
          <span className="muted">
            {schema.tables.length} tables · {schema.refs.length} refs · {schema.diagnostics.length} diagnostics ·{" "}
            {Object.entries(timings)
              .map(([k, v]) => `${k} ${v.toFixed(1)} ms`)
              .join(" · ")}
          </span>
        )}
        {error && <span className="error">{error}</span>}
      </header>
    </div>
  );
}
