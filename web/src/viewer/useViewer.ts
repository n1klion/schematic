import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SchemaWorker, parseModel } from "../worker/client";
import type { Schema, Style } from "../model";
import type { Count, ThreadAnchor } from "../api/comments";
import { type RowHit, View } from "../canvas/view";
import { measureTables } from "../render/scene";
import { dark, light } from "../render/theme";
import { bench } from "../canvas/bench";
import { buildSearchIndex } from "../ui/searchIndex";
import { type Highlights, type MarkCounts, classifyTables, countMarks, removedIds } from "../render/highlights";
import { placeGhosts, withGhosts } from "./ghosts";

// One worker per tab; it lives as long as the page.
const worker = new SchemaWorker();

/** Formats schema text in the worker; rejects when the text has syntax errors. */
export const formatSchema = (text: string) => worker.call("format", { text }).then((r) => r.text);

/** SQL DDL or Mongoose schemas of a schema text, generated in the worker. */
export const exportText = (text: string, format: "sql" | "mongoose", db?: string) => worker.call("exportText", { text, format, db });

/** Parses `text` in the worker without disturbing the schema being shown (the base of a proposal). */
export const parseSchema = async (text: string): Promise<Schema> => parseModel((await worker.call("parse", { text })).modelJson).schema;

/** What a proposal's file is compared with: the base version's model and layout. A null schema: the file is new. */
export interface Compare {
  schema: Schema | null;
  layout: string;
}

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
  /** The schema as parsed from the text; `schema` is that plus the ghost tables of a comparison. */
  const [parsed, setParsed] = useState<Schema | null>(null);
  /** Counts of the marks of the comparison, for the legend; null without one. */
  const [marks, setMarks] = useState<MarkCounts | null>(null);
  const compare = useRef<Compare | null>(null);
  /** The ghost tables of the shown schema: `first` is the index of the first one. */
  const ghosts = useRef({ first: 0, ids: [] as string[], layout: "", count: 0 });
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
  /** The style of an arrange waiting to be stored with its positions (set when it starts, taken when it lands). */
  const arrangeStyle = useRef<Style | null>(null);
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
    view.onMoved = (move) => {
      const l = layout.current;
      const diagram = l.diagram;
      // The ghost tables of a comparison are not part of the stored layout: only the real tables' positions are.
      const real = diagram === "" ? tablesRef.current.length - ghosts.current.count : tablesRef.current.length;
      const positions = Float64Array.from(view.positions).slice(0, real * 2);
      const style = move.arrange ? (arrangeStyle.current ?? undefined) : undefined;
      arrangeStyle.current = null;
      l.pending = l.pending
        .then(() => (l === layout.current ? worker.call("store", { layout: l.json, diagram, positions, style }) : null))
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
  const showPlaced = useCallback((schema: Schema, placed0: Placed) => {
    let placed = placed0;
    arrangeStyle.current = null;
    const g = ghosts.current;
    if (g.count > 0 && placed.diagram === "") {
      // The ghosts (tables the compared version removed) belong to the main diagram only.
      const idx = Uint32Array.from({ length: g.count }, (_, i) => g.first + i);
      const gs = new Float64Array(g.count * 2);
      idx.forEach((t, i) => {
        gs[i * 2] = sizes.current[t * 2]!;
        gs[i * 2 + 1] = sizes.current[t * 2 + 1]!;
      });
      const shownSizes = new Float64Array(placed.tables.length * 2);
      placed.tables.forEach((t, i) => {
        shownSizes[i * 2] = sizes.current[t * 2]!;
        shownSizes[i * 2 + 1] = sizes.current[t * 2 + 1]!;
      });
      const at = placeGhosts(g.ids, gs, g.layout, placed.positions, shownSizes);
      const tables = new Uint32Array(placed.tables.length + g.count);
      tables.set(placed.tables);
      tables.set(idx, placed.tables.length);
      const positions = new Float64Array(placed.positions.length + at.length);
      positions.set(placed.positions);
      positions.set(at, placed.positions.length);
      placed = { diagram: placed.diagram, tables, positions };
    }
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
        const { schema: schema0, json } = parseModel(modelJson);
        const view = viewRef.current;
        if (!view) return false;
        // A comparison (the review of a proposal): mark the tables, and add the removed ones as ghosts.
        let schema = schema0;
        const cmp = compare.current;
        let highlights: Highlights | null = null;
        ghosts.current = { first: schema0.tables.length, ids: [], layout: "", count: 0 };
        if (cmp) {
          highlights = classifyTables(cmp.schema, schema0);
          if (cmp.schema) {
            const merged = withGhosts(schema0, cmp.schema, removedIds(cmp.schema, highlights));
            schema = merged.schema;
            ghosts.current = { first: merged.first, ids: merged.ids, layout: cmp.layout, count: merged.ids.length };
          }
        }
        view.highlights = highlights;
        sizes.current = measureTables(schema, view.atlas);
        const t3 = performance.now();
        const placed = await worker.call("place", { layout: layoutJson, diagram: layout.current.diagram, sizes: sizes.current.subarray(0, schema0.tables.length * 2) });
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
        setParsed(schema0);
        setMarks(highlights ? countMarks(highlights) : null);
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
    setParsed(null);
    setMarks(null);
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

  /** Compares the next opened text with a base version (or with nothing); undefined/null: no comparison. */
  const setCompare = useCallback((c: Compare | null) => {
    compare.current = c;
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
        const placed = await worker.call("place", { layout: l.json, diagram: next, sizes: sizes.current.subarray(0, ghosts.current.first * 2) });
        if (seq === switchSeq.current && l === layout.current) showPlaced(schema, placed);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [schema, showPlaced],
  );

  /**
   * Arranges the shown diagram in `style`: every table (`all`, then the camera fits the result) or only the selected
   * ones (`selection`, the camera stays). The tables glide to their new places; it is one undo step, and the positions
   * and the style are stored like a drag (where the file is saved at all). Sizes are the renderer's measured cards.
   */
  const arrange = useCallback(async (style: Style, scope: "all" | "selection") => {
    const view = viewRef.current;
    const l = layout.current;
    if (!view || !schemaRef.current) return;
    const seq = switchSeq.current;
    const shown = tablesRef.current;
    // Ghost tables of a comparison are not in the layout: they follow the arranged ones.
    const ghost = l.diagram === "" ? ghosts.current.count : 0;
    const real = shown.length - ghost;
    const selected = [...view.selected].filter((s) => s < real).sort((a, b) => a - b);
    if (scope === "selection" && selected.length < 2) return;
    try {
      const { positions } = await worker.call("arrange", {
        diagram: l.diagram,
        style,
        scope,
        selection: scope === "selection" ? Uint32Array.from(selected, (s) => shown[s]!) : undefined,
        positions: scope === "selection" ? Float64Array.from(view.positions.subarray(0, real * 2)) : undefined,
        sizes: sizes.current.subarray(0, ghosts.current.first * 2),
      });
      if (seq !== switchSeq.current || l !== layout.current || viewRef.current !== view) return;
      let all = positions;
      if (ghost > 0) {
        const g = ghosts.current;
        const gs = new Float64Array(ghost * 2);
        const shownSizes = new Float64Array(real * 2);
        for (let i = 0; i < ghost; i++) {
          gs[i * 2] = sizes.current[(g.first + i) * 2]!;
          gs[i * 2 + 1] = sizes.current[(g.first + i) * 2 + 1]!;
        }
        for (let i = 0; i < real; i++) {
          shownSizes[i * 2] = sizes.current[shown[i]! * 2]!;
          shownSizes[i * 2 + 1] = sizes.current[shown[i]! * 2 + 1]!;
        }
        const at = placeGhosts(g.ids, gs, g.layout, positions, shownSizes);
        all = new Float64Array(positions.length + at.length);
        all.set(positions);
        all.set(at, positions.length);
      }
      // Only tables that actually move take part, so a small change is a small undo entry.
      const slots: number[] = [];
      const candidates = scope === "selection" ? selected : Array.from(shown, (_, s) => s);
      for (const s of candidates) {
        if (all[s * 2] !== view.positions[s * 2] || all[s * 2 + 1] !== view.positions[s * 2 + 1]) slots.push(s);
      }
      const to = new Float32Array(slots.length * 2);
      slots.forEach((s, i) => {
        to[i * 2] = all[s * 2]!;
        to[i * 2 + 1] = all[s * 2 + 1]!;
      });
      arrangeStyle.current = style;
      if (slots.length === 0) {
        // Nothing moves, but the style is still the diagram's choice.
        view.onMoved?.({ slots, from: to, to, arrange: true });
        if (scope === "all") view.fit();
        return;
      }
      view.arrangeTo(slots, to, scope === "all");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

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

  /** The shown diagram for an export, with the selected slots; null when nothing is shown. */
  const exportSource = useCallback(() => {
    const view = viewRef.current;
    const snapshot = view?.snapshot();
    return view && snapshot ? { snapshot, selected: [...view.selected].sort((a, b) => a - b) } : null;
  }, []);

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
    parsed,
    marks,
    setCompare,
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
    arrange,
    setComments,
    exportSource,
    leaveSearch,
  };
}

export type Viewer = ReturnType<typeof useViewer>;
