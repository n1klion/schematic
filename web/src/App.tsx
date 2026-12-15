import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SchemaWorker, parseModel } from "./worker/client";
import { examples } from "./examples";
import type { Schema } from "./model";
import { View } from "./canvas/view";
import { measureTables } from "./render/scene";
import { dark, light } from "./render/theme";
import { bench } from "./canvas/bench";
import { Inspector } from "./ui/Inspector";
import { Sidebar } from "./ui/Sidebar";
import { AuthMenu, useAuth } from "./ui/AuthMenu";
import { ThemeToggle, useTheme } from "./ui/ThemeToggle";
import { buildSearchIndex } from "./ui/searchIndex";

// One worker per tab; it lives as long as the page.
const worker = new SchemaWorker();

const src = new URLSearchParams(location.search).get("src");

const themes = { light, dark };
/** Width of the inspector column, CSS px (keep in sync with styles.css). */
const INSPECTOR_WIDTH = 320;

interface Placed {
  diagram: string;
  tables: Uint32Array;
  positions: Float64Array;
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View | null>(null);
  const [name, setName] = useState(src ?? "shop-postgres");
  const [schema, setSchema] = useState<Schema | null>(null);
  const [timings, setTimings] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  /** Selected tables (schema indices) and the selected relationship (schema ref index). */
  const [selected, setSelected] = useState<number[]>([]);
  const [selRef, setSelRef] = useState<number | null>(null);
  /** The shown diagram: its name ("" is the main one) and its tables (schema indices, in slot order). */
  const [diagram, setDiagram] = useState("");
  const [tables, setTables] = useState<Uint32Array>(() => new Uint32Array(0));
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [focusSearch, setFocusSearch] = useState(0);
  const { pref, setPref, effective } = useTheme();
  const { user, setUser, signOut } = useAuth();

  // The stored layout (JSON; it holds every diagram) of the loaded schema. Replacing the object invalidates the
  // asynchronous work of the previous schema. `pending` serializes `store` calls so none works on a stale JSON.
  const layout = useRef({ json: "", diagram: "", pending: Promise.resolve() as Promise<unknown> });
  const sizes = useRef<Float64Array>(new Float64Array(0));
  const tablesRef = useRef<Uint32Array>(tables);
  const slotOf = useRef(new Map<number, number>());
  const switchSeq = useRef(0);
  const inspectorOpen = selected.length > 0 || selRef !== null;
  const inspectorOpenRef = useRef(false);
  inspectorOpenRef.current = inspectorOpen;
  const effectiveRef = useRef(effective);
  effectiveRef.current = effective;

  useEffect(() => {
    const view = new View(canvasRef.current!, themes[effectiveRef.current]);
    viewRef.current = view;
    view.onSelectionChange = (slots) => setSelected(slots.map((s) => tablesRef.current[s]!));
    view.onRefChange = setSelRef;
    view.onMoved = () => {
      const l = layout.current;
      const diagram = l.diagram;
      const positions = Float64Array.from(view.positions);
      l.pending = l.pending
        .then(() => (l === layout.current ? worker.call("store", { layout: l.json, diagram, positions }) : null))
        .then((r) => {
          if (r && l === layout.current) l.json = r.layout;
        })
        .catch((e: Error) => setError(e.message));
    };
    Object.assign(window, { schematic: { view, bench: (opts?: object) => bench(view, opts) } });
    return () => view.dispose();
  }, []);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = effective;
    viewRef.current?.setTheme(themes[effective]);
  }, [effective]);

  /** Shows a placed diagram on the canvas. */
  const showPlaced = useCallback((schema: Schema, placed: Placed) => {
    layout.current.diagram = placed.diagram;
    tablesRef.current = placed.tables;
    slotOf.current = new Map(Array.from(placed.tables, (t, s) => [t, s]));
    setTables(placed.tables);
    setDiagram(placed.diagram);
    viewRef.current!.show(schema, placed.tables, sizes.current, placed.positions);
  }, []);

  useEffect(() => {
    let cancelled = false;
    layout.current = { json: "", diagram: "", pending: Promise.resolve() };
    switchSeq.current++;
    setSelected([]);
    setSelRef(null);
    (async () => {
      const t0 = performance.now();
      const text = name === src ? await (await fetch(src)).text() : (examples[name] ?? "");
      const t1 = performance.now();
      const { modelJson, timings } = await worker.call("load", { text });
      const t2 = performance.now();
      const { schema, json } = parseModel(modelJson);
      const view = viewRef.current!;
      sizes.current = measureTables(schema, view.atlas);
      const t3 = performance.now();
      const placed = await worker.call("place", { layout: "", diagram: "", sizes: sizes.current });
      const t4 = performance.now();
      if (cancelled) return;
      showPlaced(schema, placed);
      const t5 = performance.now();
      setSchema(schema);
      setTimings({ fetch: t1 - t0, ...timings, json, load: t2 - t1, measure: t3 - t2 - json, place: t4 - t3, scene: t5 - t4 });
      setError(null);
    })().catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [name, showPlaced]);

  const index = useMemo(() => (schema ? buildSearchIndex(schema) : null), [schema]);
  const available = useMemo(() => new Set(tables), [tables]);

  const switchDiagram = useCallback(
    async (next: string) => {
      if (!schema) return;
      const l = layout.current;
      const seq = ++switchSeq.current;
      try {
        await l.pending;
        const placed = await worker.call("place", { layout: l.json, diagram: next, sizes: sizes.current });
        if (seq === switchSeq.current && l === layout.current) showPlaced(schema, placed);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [schema, showPlaced],
  );

  /** Selects one table and brings it to the center of the canvas. */
  const pick = useCallback((table: number) => {
    const view = viewRef.current;
    const slot = slotOf.current.get(table);
    if (!view || slot === undefined) return;
    view.select([slot]);
    view.focus([slot], inspectorOpenRef.current ? 0 : INSPECTOR_WIDTH);
  }, []);

  const leaveSearch = useCallback(() => viewRef.current?.canvas.focus(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (((e.metaKey || e.ctrlKey) && e.code === "KeyF") || (e.key === "/" && plain && !typing)) {
        e.preventDefault();
        setSidebarOpen(true);
        setFocusSearch((n) => n + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const classes = ["app", sidebarOpen ? "" : "sidebar-closed", inspectorOpen ? "inspector-open" : ""];
  return (
    <div className={classes.join(" ").trim()}>
      <header>
        <button className="icon" onClick={() => setSidebarOpen(!sidebarOpen)} title="Toggle sidebar" aria-pressed={sidebarOpen}>
          ☰
        </button>
        <strong>Schematic</strong>
        <select value={name} onChange={(e) => setName(e.target.value)}>
          {[...Object.keys(examples), ...(src ? [src] : [])].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        {schema && (
          <span className="muted stats" data-testid="stats">
            {schema.tables.length} tables · {schema.refs.length} refs · {schema.diagnostics.length} diagnostics ·{" "}
            {Object.entries(timings)
              .map(([k, v]) => `${k} ${v.toFixed(1)} ms`)
              .join(" · ")}
          </span>
        )}
        {selected.length > 0 && <span data-testid="selection">{selected.length} selected</span>}
        {error && <span className="error">{error}</span>}
        <ThemeToggle pref={pref} onChange={setPref} />
        <AuthMenu user={user} onUser={setUser} onSignOut={signOut} />
      </header>
      <aside className="sidebar">
        {schema && index && (
          <Sidebar
            schema={schema}
            tables={tables}
            index={index}
            selected={selected}
            diagram={diagram}
            onDiagram={switchDiagram}
            onPick={pick}
            onLeaveSearch={leaveSearch}
            focusSearch={focusSearch}
          />
        )}
      </aside>
      <main className="canvas-wrap">
        <canvas ref={canvasRef} className="diagram" />
      </main>
      <aside className="inspector">
        {schema && inspectorOpen && (
          <Inspector schema={schema} selected={selected} selectedRef={selRef} available={available} onSelectTable={pick} />
        )}
      </aside>
    </div>
  );
}
