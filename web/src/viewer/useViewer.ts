import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SchemaWorker, parseModel } from "../worker/client";
import type { Schema } from "../model";
import type { Count, ThreadAnchor } from "../api/comments";
import { type RowHit, View } from "../canvas/view";
import { measureTables } from "../render/scene";
import { dark, light } from "../render/theme";
import { bench } from "../canvas/bench";
import { buildSearchIndex } from "../ui/searchIndex";

// One worker per tab; it lives as long as the page.
const worker = new SchemaWorker();

/** Formats schema text in the worker; rejects when the text has syntax errors. */
export const formatSchema = (text: string) => worker.call("format", { text }).then((r) => r.text);

const themes = { light, dark };
/** Width of the inspector column, CSS px (keep in sync with styles.css). */
const INSPECTOR_WIDTH = 320;

interface Placed {
  diagram: string;
  tables: Uint32Array;
  positions: Float64Array;
}

export interface OpenOptions {
  /** Keep the camera and the shown diagram (a reload of the same schema). */
  keepView?: boolean;
  /** Extra timings to show next to the worker's (e.g. the fetch). */
  timings?: Record<string, number>;
}

/** Pointer events of the canvas that the page reacts to. */
export interface CanvasEvents {
  /** A comment badge was clicked. */
  onBadge?: (anchor: ThreadAnchor) => void;
  /** A right click on a table row or header (`clientX`, `clientY`); return true to suppress the browser's menu. */
  onContextMenu?: (hit: RowHit, clientX: number, clientY: number) => boolean;
}

/**
 * The diagram viewer: owns the canvas `View`, the worker pipeline (load, measure, place) and the selection state.
 * `effective` is the theme to draw with. `onLayout` is called with the new layout JSON after tables were moved; pass nothing to keep moves local.
 */
export function useViewer(effective: "light" | "dark", onLayout?: (layoutJson: string) => void, events?: CanvasEvents) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View | null>(null);
  const [schema, setSchema] = useState<Schema | null>(null);
  /** The text `schema` was parsed from. */
  const [source, setSource] = useState("");
  const schemaRef = useRef<Schema | null>(null);
  schemaRef.current = schema;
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

  // The stored layout (JSON; it holds every diagram) of the loaded schema. Replacing the object invalidates the
  // asynchronous work of the previous schema. `pending` serializes `store` calls so none works on a stale JSON.
  const layout = useRef({ json: "", diagram: "", pending: Promise.resolve() as Promise<unknown> });
  const sizes = useRef<Float64Array>(new Float64Array(0));
  const tablesRef = useRef<Uint32Array>(tables);
  const slotOf = useRef(new Map<number, number>());
  const switchSeq = useRef(0);
  const openSeq = useRef(0);
  const inspectorOpen = selected.length > 0 || selRef !== null;
  const inspectorOpenRef = useRef(false);
  inspectorOpenRef.current = inspectorOpen;
  const effectiveRef = useRef(effective);
  effectiveRef.current = effective;
  const onLayoutRef = useRef(onLayout);
  onLayoutRef.current = onLayout;
  const eventsRef = useRef(events);
  eventsRef.current = events;

  useEffect(() => {
    const view = new View(canvasRef.current!, themes[effectiveRef.current]);
    viewRef.current = view;
    view.onSelectionChange = (slots) => setSelected(slots.map((s) => tablesRef.current[s]!));
    view.onRefChange = setSelRef;
    view.onBadgeClick = (a) => eventsRef.current?.onBadge?.(a);
    view.onContextMenu = (hit, x, y) => eventsRef.current?.onContextMenu?.(hit, x, y) ?? false;
    view.onMoved = () => {
      const l = layout.current;
      const diagram = l.diagram;
      const positions = Float64Array.from(view.positions);
      l.pending = l.pending
        .then(() => (l === layout.current ? worker.call("store", { layout: l.json, diagram, positions }) : null))
        .then((r) => {
          if (r && l === layout.current) {
            l.json = r.layout;
            onLayoutRef.current?.(r.layout);
          }
        })
        .catch((e: Error) => setError(e.message));
    };
    Object.assign(window, { schematic: { view, bench: (opts?: object) => bench(view, opts) } });
    return () => {
      openSeq.current++;
      viewRef.current = null;
      view.dispose();
    };
  }, []);

  useLayoutEffect(() => {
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

  /**
   * Parses `text`, places it with the stored `layoutJson` and shows it. A newer `open` supersedes an older one
   * (which then resolves to false). Failures are reported through `error`.
   */
  const open = useCallback(
    async (text: string, layoutJson: string, opts?: OpenOptions): Promise<boolean> => {
      const seq = ++openSeq.current;
      const view0 = viewRef.current;
      const prev = schemaRef.current;
      const keep = opts?.keepView
        ? {
            camera: view0?.camera,
            diagram: layout.current.diagram,
            // the selected tables by id: their indices change when the text does
            selected: prev ? Array.from(view0?.selected ?? [], (s) => prev.tables[tablesRef.current[s]!]?.id) : [],
          }
        : null;
      layout.current = { json: layoutJson, diagram: keep?.diagram ?? "", pending: Promise.resolve() };
      switchSeq.current++;
      if (!keep) {
        setSelected([]);
        setSelRef(null);
      }
      try {
        const t1 = performance.now();
        const { modelJson, timings: wt } = await worker.call("load", { text });
        if (seq !== openSeq.current) return false;
        const t2 = performance.now();
        const { schema, json } = parseModel(modelJson);
        const view = viewRef.current;
        if (!view) return false;
        sizes.current = measureTables(schema, view.atlas);
        const t3 = performance.now();
        const placed = await worker.call("place", { layout: layoutJson, diagram: layout.current.diagram, sizes: sizes.current });
        if (seq !== openSeq.current) return false;
        const t4 = performance.now();
        showPlaced(schema, placed);
        if (keep?.camera) {
          view.camera = keep.camera;
          view.invalidate();
        }
        if (keep && keep.selected.length > 0) {
          const ids = new Set(keep.selected);
          const slots: number[] = [];
          placed.tables.forEach((t, slot) => ids.has(schema.tables[t]?.id) && slots.push(slot));
          view.select(slots);
        }
        const t5 = performance.now();
        setSchema(schema);
        setSource(text);
        setTimings({ ...opts?.timings, ...wt, json, load: t2 - t1, measure: t3 - t2 - json, place: t4 - t3, scene: t5 - t4 });
        setError(null);
        return true;
      } catch (e) {
        if (seq === openSeq.current) setError((e as Error).message);
        return false;
      }
    },
    [showPlaced],
  );

  /** Forgets the shown schema (e.g. when the project has no file). */
  const clear = useCallback(() => {
    openSeq.current++;
    layout.current = { json: "", diagram: "", pending: Promise.resolve() };
    setSchema(null);
    setSource("");
    setSelected([]);
    setSelRef(null);
  }, []);

  /** The latest layout JSON, after pending moves were stored. */
  const currentLayout = useCallback(async () => {
    const l = layout.current;
    await l.pending;
    return l.json;
  }, []);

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

  /** Selects one table on the canvas without moving the camera. */
  const highlight = useCallback((table: number) => {
    const slot = slotOf.current.get(table);
    if (slot !== undefined) viewRef.current?.select([slot]);
  }, []);

  /** Shows the open-thread counts of the open file as badges on the canvas. */
  const setComments = useCallback((counts: Count[]) => viewRef.current?.setComments(counts), []);

  const leaveSearch = useCallback(() => viewRef.current?.canvas.focus(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      // Inside the code editor ⌘F is the editor's own search.
      if (e.defaultPrevented || e.shiftKey || (t instanceof Element && t.closest(".cm-editor"))) return;
      if (((e.metaKey || e.ctrlKey) && e.code === "KeyF") || (e.key === "/" && plain && !typing)) {
        e.preventDefault();
        setSidebarOpen(true);
        setFocusSearch((n) => n + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return {
    canvasRef,
    schema,
    source,
    timings,
    error,
    setError,
    selected,
    selRef,
    diagram,
    tables,
    sidebarOpen,
    setSidebarOpen,
    focusSearch,
    index,
    available,
    inspectorOpen,
    open,
    clear,
    currentLayout,
    switchDiagram,
    pick,
    highlight,
    setComments,
    leaveSearch,
  };
}

export type Viewer = ReturnType<typeof useViewer>;
