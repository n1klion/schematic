// The schema editor: CodeMirror 6 with the .schm language, diagnostics, completion and table navigation.
// Loaded lazily (see EditorPane), so none of CodeMirror is part of the viewer bundle.

import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, foldService, indentOnInput, indentUnit } from "@codemirror/language";
import { lintGutter, lintKeymap, setDiagnostics, type Diagnostic as LintDiagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { ChangeSet, Compartment, EditorState, RangeSet, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, GutterMarker, drawSelection, gutter, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Count, ThreadAnchor } from "../api/comments";
import { resolveMarkers } from "../comments/markers";
import type { Schema } from "../model";
import { completeSchema, findTableOfPath } from "./completion";
import { createOffsetMap } from "./offsets";
import { QuickPick } from "./QuickPick";
import { schmLanguage } from "./schm";
import { editorTheme } from "./theme";
import type { EditorHandle } from "./types";
import { Button } from "@/components/ui/button";

export interface SchemaEditorProps {
  initialText: string;
  readOnly: boolean;
  theme: "light" | "dark";
  /** The document changed (called on every change: debounce in the caller). */
  onChange: () => void;
  /** The cursor is in the block of this table (schema index); debounced 150 ms, only while the editor has focus. */
  onCursorTable: (table: number) => void;
  /** Go to table: ctrl/cmd-click, F12 or the quick pick. */
  onGotoTable: (table: number) => void;
  onFormat: () => void;
  /** A comment marker in the gutter was clicked. */
  onCommentMarker?: (anchor: ThreadAnchor) => void;
  onReady?: () => void;
  ref?: Ref<EditorHandle>;
}

// --- Anchors: where the tables and diagnostics of the last parse are in the document now. -----------------------

interface Anchors {
  schema: Schema | null;
  /** `[from, to, nameFrom, nameTo]` per schema table. */
  tables: Int32Array;
  /** `[from, to]` per diagnostic. */
  diags: Int32Array;
}

const NO_ANCHORS: Anchors = { schema: null, tables: new Int32Array(0), diags: new Int32Array(0) };
const setAnchors = StateEffect.define<Anchors>();

function mapAll(src: Int32Array, changes: ChangeSet): Int32Array {
  const out = new Int32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = changes.mapPos(src[i]!, i % 2 === 0 ? 1 : -1);
  return out;
}

const anchorsField = StateField.define<Anchors>({
  create: () => NO_ANCHORS,
  update(a, tr) {
    for (const e of tr.effects) if (e.is(setAnchors)) return e.value;
    if (!tr.docChanged || (a.tables.length === 0 && a.diags.length === 0)) return a;
    return { schema: a.schema, tables: mapAll(a.tables, tr.changes), diags: mapAll(a.diags, tr.changes) };
  },
});

/** The highlighted name of the table selected on the canvas. */
const setHighlight = StateEffect.define<{ from: number; to: number } | null>();
const highlightMark = Decoration.mark({ class: "cm-table-hl" });
const highlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(d, tr) {
    d = d.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setHighlight)) continue;
      d = e.value && e.value.to > e.value.from ? Decoration.set([highlightMark.range(e.value.from, e.value.to)]) : Decoration.none;
    }
    return d;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// --- Comment markers: a gutter mark on the lines of commented tables and columns. ----------------------------------

class CommentMarker extends GutterMarker {
  constructor(
    readonly anchor: ThreadAnchor,
    readonly open: number,
  ) {
    super();
  }
  eq(other: GutterMarker) {
    return other instanceof CommentMarker && other.open === this.open && other.anchor.table === this.anchor.table && other.anchor.column === this.anchor.column;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-comment-marker";
    el.textContent = "💬";
    el.title = `${this.open} open ${this.open === 1 ? "thread" : "threads"}`;
    return el;
  }
}

const setCommentMarkers = StateEffect.define<RangeSet<GutterMarker>>();
const commentMarkers = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(m, tr) {
    for (const e of tr.effects) if (e.is(setCommentMarkers)) return e.value;
    return tr.docChanged ? m.map(tr.changes) : m;
  },
});

/** The innermost table whose block contains `pos`, as a schema index. */
function tableAt(a: Anchors, pos: number): number | null {
  let best: number | null = null;
  let size = Infinity;
  const t = a.tables;
  for (let i = 0; i < t.length; i += 4) {
    const from = t[i]!;
    const to = t[i + 1]!;
    if (from <= pos && pos <= to && to - from < size) {
      size = to - from;
      best = i / 4;
    }
  }
  return best;
}

// --- Source text helpers ---------------------------------------------------------------------------------------

/** Brace balance of a line, ignoring strings and `//` comments. */
function braces(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "/" && text[i + 1] === "/") break;
    if (c === "'" || c === '"' || c === "`") {
      const e = text.indexOf(c, i + 1);
      if (e < 0) break;
      i = e;
    } else if (c === "{") n++;
    else if (c === "}") n--;
  }
  return n;
}

const MAX_FOLD_LINES = 3000;

/** Folds a `{ ... }` block that opens at the end of the line. Scans at most MAX_FOLD_LINES lines. */
const foldBlocks = foldService.of((state, lineStart) => {
  const doc = state.doc;
  const line = doc.lineAt(lineStart);
  const open = line.text.replace(/\s*\/\/.*$/, "").trimEnd();
  if (!open.endsWith("{") || braces(line.text) <= 0) return null;
  let depth = braces(line.text);
  const last = Math.min(doc.lines, line.number + MAX_FOLD_LINES);
  for (let n = line.number + 1; n <= last; n++) {
    const l = doc.line(n);
    const d = braces(l.text);
    if (depth + d <= 0) {
      const close = l.text.indexOf("}");
      return { from: line.from + open.length, to: l.from + Math.max(0, close) };
    }
    depth += d;
  }
  return null;
});

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The text the completion scanner looks at: the block of the table around the cursor (with a synthetic database
 * header, so the engine is known), or a window before the cursor. */
function completionText(state: EditorState, pos: number): string {
  const a = state.field(anchorsField);
  const doc = state.doc;
  const schema = a.schema;
  if (schema && a.tables.length > 0) {
    let outer = -1;
    let before = -1;
    for (let i = 0; i < a.tables.length; i += 4) {
      const t = schema.tables[i / 4];
      if (!t || t.owner !== null) continue;
      const from = a.tables[i]!;
      const to = a.tables[i + 1]!;
      if (from <= pos && pos <= to) outer = i / 4;
      else if (to <= pos && (before < 0 || to > a.tables[before * 4 + 1]!)) before = i / 4;
    }
    const anchor = outer >= 0 ? outer : before;
    if (anchor >= 0) {
      const start = outer >= 0 ? a.tables[anchor * 4]! : a.tables[anchor * 4 + 1]!;
      const db = schema.databases[schema.tables[anchor]!.database];
      if (db && pos - start < 200_000) return `${db.engine} "${db.name}" {\n${doc.sliceString(start, pos)}`;
    }
  }
  return doc.sliceString(Math.max(0, pos - 20_000), pos);
}

function complete(ctx: CompletionContext): CompletionResult | null {
  const a = ctx.state.field(anchorsField);
  const r = completeSchema(completionText(ctx.state, ctx.pos), a.schema, ctx.explicit);
  if (!r) return null;
  return {
    from: ctx.pos - r.replace,
    options: r.options.map((o) => ({ label: o.label, type: o.type, detail: o.detail })),
    validFor: r.word ? /^[\p{L}\p{N}_$]*$/u : undefined,
  };
}

/** The table a name or a dotted path at `pos` points at: a definition or a reference. */
function tableUnder(state: EditorState, pos: number): { table: number; definition: boolean } | null {
  const a = state.field(anchorsField);
  const schema = a.schema;
  if (!schema) return null;
  for (let i = 0; i < a.tables.length; i += 4) {
    if (a.tables[i + 2]! <= pos && pos <= a.tables[i + 3]! && a.tables[i + 3]! > a.tables[i + 2]!) return { table: i / 4, definition: true };
  }
  const line = state.doc.lineAt(pos);
  const at = pos - line.from;
  const left = /[\p{L}\p{N}_$."*]*$/u.exec(line.text.slice(0, at))?.[0] ?? "";
  const right = /^[\p{L}\p{N}_$"]*/u.exec(line.text.slice(at))?.[0] ?? "";
  const path = (left + right).replace(/"/g, "").replace(/^\.+|\.+$/g, "");
  if (!path) return null;
  const here = tableAt(a, pos);
  const owner = here === null ? null : schema.tables[here];
  const db = owner ? schema.databases[owner.database]?.name : undefined;
  const t = findTableOfPath(schema, path, db);
  if (!t) return null;
  return { table: schema.tables.indexOf(t), definition: false };
}

function visible(view: EditorView, pos: number): boolean {
  const c = view.coordsAtPos(pos);
  if (!c) return false;
  const r = view.scrollDOM.getBoundingClientRect();
  return c.top >= r.top + 20 && c.bottom <= r.bottom - 20;
}

// ---------------------------------------------------------------------------------------------------------------

export default function SchemaEditor(props: SchemaEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const cb = useRef(props);
  cb.current = props;
  const [quick, setQuick] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [schema, setSchema] = useState<Schema | null>(null);
  const themeC = useRef(new Compartment());
  const readOnlyC = useRef(new Compartment());
  const snapshots = useRef<{ text: string; changes: ChangeSet }[]>([]);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastCursor = useRef(-1);
  const fileInput = useRef<HTMLInputElement>(null);
  const counts = useRef<Count[]>([]);
  /** The last parsed model and the mapping of its byte offsets into the document (exact until the next edit). */
  const parsedRef = useRef<{ schema: Schema; at: (byte: number, assoc: 1 | -1) => number } | null>(null);

  /** One marker per line that holds the name of a commented table or column. */
  const applyMarkers = () => {
    const view = viewRef.current;
    const p = parsedRef.current;
    if (!view || !p) return;
    const byLine = new Map<number, CommentMarker>();
    const markers = resolveMarkers(p.schema, counts.current).sort((a, b) => (a.column ?? -1) - (b.column ?? -1));
    for (const m of markers) {
      const t = p.schema.tables[m.table]!;
      const col = m.column === null ? undefined : t.columns[m.column];
      const span = col ? (col.name_span ?? col.span ?? t.span) : (t.name_span ?? t.span);
      const line = view.state.doc.lineAt(Math.min(view.state.doc.length, p.at(span.start, 1))).from;
      if (!byLine.has(line)) byLine.set(line, new CommentMarker(m.anchor, m.open));
    }
    view.dispatch({ effects: setCommentMarkers.of(RangeSet.of([...byLine].map(([from, mk]) => mk.range(from)), true)) });
  };

  /** Moves the cursor to a table's name and scrolls there. */
  const showTable = (view: EditorView, table: number, select: boolean) => {
    const a = view.state.field(anchorsField);
    const from = a.tables[table * 4 + 2];
    const to = a.tables[table * 4 + 3];
    if (from === undefined || to === undefined) return;
    view.dispatch({
      selection: select ? { anchor: from } : undefined,
      effects: [setHighlight.of({ from, to }), EditorView.scrollIntoView(from, { y: visible(view, from) ? "nearest" : "center", yMargin: 60 })],
    });
  };

  useImperativeHandle(
    props.ref,
    (): EditorHandle => ({
      getText() {
        const view = viewRef.current;
        if (!view) throw new Error("The editor was closed");
        return view.state.doc.toString();
      },
      snapshot() {
        const doc = viewRef.current!.state.doc;
        const text = doc.toString();
        snapshots.current = [...snapshots.current.slice(-3), { text, changes: ChangeSet.empty(doc.length) }];
        return text;
      },
      setParsed(parsed, text) {
        const view = viewRef.current;
        if (!view) return;
        let changes: ChangeSet | null = null;
        const i = snapshots.current.findIndex((s) => s.text === text);
        if (i >= 0) {
          changes = snapshots.current[i]!.changes;
          snapshots.current = snapshots.current.slice(i + 1);
        } else if (view.state.doc.length !== text.length || view.state.doc.toString() !== text) {
          return; // a result for text that is gone; the next parse will follow
        }
        const offsets = createOffsetMap(text);
        const len = view.state.doc.length;
        const at = (byte: number, assoc: 1 | -1) => {
          const p = offsets.toIndex(byte);
          return Math.min(len, changes ? changes.mapPos(p, assoc) : p);
        };
        const tables = new Int32Array(parsed.tables.length * 4);
        parsed.tables.forEach((t, k) => {
          tables[k * 4] = at(t.span.start, 1);
          tables[k * 4 + 1] = at(t.span.end, -1);
          const n = t.name_span ?? t.span;
          tables[k * 4 + 2] = at(n.start, 1);
          tables[k * 4 + 3] = at(n.end, -1);
        });
        const shown = parsed.diagnostics.slice(0, 5000);
        const diags = new Int32Array(shown.length * 2);
        const lint: LintDiagnostic[] = shown.map((d, k) => {
          let from = at(d.span.start, 1);
          let to = at(d.span.end, -1);
          if (to <= from) {
            if (from >= len) from = Math.max(0, len - 1);
            to = Math.min(len, from + 1);
          }
          diags[k * 2] = from;
          diags[k * 2 + 1] = to;
          return { from, to, severity: d.severity, message: d.message, source: d.code };
        });
        lastCursor.current = -1;
        view.dispatch(setDiagnostics(view.state, lint), { effects: setAnchors.of({ schema: parsed, tables, diags }) });
        setSchema(parsed);
        parsedRef.current = { schema: parsed, at };
        applyMarkers();
      },
      setComments(next) {
        counts.current = next;
        applyMarkers();
      },
      replaceAll(text) {
        const view = viewRef.current;
        if (!view) return;
        const old = view.state.doc.toString();
        if (old === text) return;
        let p = 0;
        const max = Math.min(old.length, text.length);
        while (p < max && old.charCodeAt(p) === text.charCodeAt(p)) p++;
        let s = 0;
        while (s < max - p && old.charCodeAt(old.length - 1 - s) === text.charCodeAt(text.length - 1 - s)) s++;
        view.dispatch({ changes: { from: p, to: old.length - s, insert: text.slice(p, text.length - s) }, userEvent: "input.replace", scrollIntoView: true });
      },
      reveal(table) {
        const view = viewRef.current;
        if (view) showTable(view, table, false);
      },
      gotoDiagnostic(index) {
        const view = viewRef.current;
        const from = view?.state.field(anchorsField).diags[index * 2];
        if (!view || from === undefined) return;
        view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
        view.focus();
      },
      hasFocus: () => viewRef.current?.hasFocus ?? false,
      focus: () => viewRef.current?.focus(),
      toast(message) {
        clearTimeout(toastTimer.current);
        setToast(message);
        toastTimer.current = setTimeout(() => setToast(null), 3500);
      },
    }),
    [],
  );

  useEffect(() => {
    const parent = host.current!;
    const initial = cb.current.initialText;
    snapshots.current = [{ text: initial, changes: ChangeSet.empty(initial.length) }];
    let cursorTimer: ReturnType<typeof setTimeout> | undefined;

    const gotoAt = (view: EditorView, pos: number): boolean => {
      const hit = tableUnder(view.state, pos);
      if (!hit) return false;
      if (!hit.definition) showTable(view, hit.table, true);
      cb.current.onGotoTable(hit.table);
      return true;
    };

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: initial,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          foldGutter(),
          lintGutter(),
          commentMarkers,
          gutter({
            class: "cm-comment-gutter",
            markers: (v) => v.state.field(commentMarkers),
            initialSpacer: () => new CommentMarker({ table: "", column: null }, 0),
            domEventHandlers: {
              mousedown(v, line) {
                let hit: CommentMarker | null = null;
                v.state.field(commentMarkers).between(line.from, line.to, (_f, _t, m) => {
                  if (m instanceof CommentMarker) hit = m;
                });
                if (!hit) return false;
                cb.current.onCommentMarker?.((hit as CommentMarker).anchor);
                return true;
              },
            },
          }),
          drawSelection(),
          history(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightSelectionMatches(),
          autocompletion({ override: [complete] }),
          EditorState.tabSize.of(2),
          indentUnit.of("  "),
          schmLanguage,
          foldBlocks,
          anchorsField,
          highlightField,
          themeC.current.of(editorTheme(cb.current.theme)),
          readOnlyC.current.of(EditorState.readOnly.of(cb.current.readOnly)),
          keymap.of([
            { key: "Mod-p", preventDefault: true, run: () => (setQuick(true), true) },
            { key: "Mod-Shift-f", preventDefault: true, run: () => (cb.current.onFormat(), true) },
            { key: "F12", preventDefault: true, run: (v) => gotoAt(v, v.state.selection.main.head) },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...foldKeymap,
            ...completionKeymap,
            ...lintKeymap,
          ]),
          EditorView.domEventHandlers({
            mousedown(e, v) {
              if (!(isMac ? e.metaKey : e.ctrlKey) || e.button !== 0) return false;
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
              if (pos === null || !gotoAt(v, pos)) return false;
              e.preventDefault();
              return true;
            },
          }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) {
              for (const s of snapshots.current) s.changes = s.changes.compose(u.changes);
              cb.current.onChange();
            }
            if ((u.selectionSet || u.focusChanged) && u.view.hasFocus) {
              clearTimeout(cursorTimer);
              cursorTimer = setTimeout(() => {
                const table = tableAt(u.view.state.field(anchorsField), u.view.state.selection.main.head);
                if (table !== null && table !== lastCursor.current) {
                  lastCursor.current = table;
                  cb.current.onCursorTable(table);
                }
              }, 150);
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    cb.current.onReady?.();
    return () => {
      clearTimeout(cursorTimer);
      clearTimeout(toastTimer.current);
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: themeC.current.reconfigure(editorTheme(props.theme)) });
  }, [props.theme]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: readOnlyC.current.reconfigure(EditorState.readOnly.of(props.readOnly)) });
  }, [props.readOnly]);

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const view = viewRef.current;
      if (view) replaceInView(view, text);
    } catch {
      setToast("Cannot read the file");
    }
  };

  return (
    <div className="relative flex min-w-0 flex-1 flex-col bg-background">
      <div className="flex flex-none items-center gap-2 border-b bg-card px-2 py-1">
        {props.readOnly ? (
          <span className="text-muted-foreground">Read only</span>
        ) : (
          <>
            <Button variant="outline" size="xs" title="Format the document (⌘⇧F)" onClick={() => props.onFormat()}>
              Format
            </Button>
            <Button variant="outline" size="xs" title="Replace the document with the content of a file" onClick={() => fileInput.current?.click()}>
              Import .schm…
            </Button>
            <input ref={fileInput} type="file" accept=".schm,text/plain" hidden onChange={(e) => (void importFile(e.target.files?.[0]), (e.target.value = ""))} />
          </>
        )}
        <span className="flex-1" />
        <Button variant="outline" size="xs" title={`Go to table (${isMac ? "⌘" : "Ctrl+"}P)`} onClick={() => setQuick(true)}>
          Go to table…
        </Button>
      </div>
      <div ref={host} className="min-h-0 flex-1 [&_.cm-editor]:h-full" />
      {quick && (
        <QuickPick
          schema={schema}
          onClose={() => {
            setQuick(false);
            viewRef.current?.focus();
          }}
          onPick={(table) => {
            const view = viewRef.current;
            setQuick(false);
            if (view) {
              showTable(view, table, true);
              view.focus();
            }
            props.onGotoTable(table);
          }}
        />
      )}
      {toast && (
        <div className="absolute bottom-3.5 left-1/2 z-[5] -translate-x-1/2 rounded-md border bg-card px-3 py-1.5 shadow-lg" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function replaceInView(view: EditorView, text: string) {
  const doc: Text = view.state.doc;
  view.dispatch({ changes: { from: 0, to: doc.length, insert: text }, userEvent: "input.paste", scrollIntoView: true });
}
