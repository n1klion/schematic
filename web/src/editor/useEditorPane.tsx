// Glue between the code editor and the viewer: live preview, selection sync, formatting and the editor shortcuts.

import type { Count, ThreadAnchor } from "../api/comments";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type Viewer, formatSchema } from "../viewer/useViewer";
import { EditorPane } from "./EditorPane";
import type { EditorHandle } from "./types";

/** Quiet period before the preview re-parses; slower after a slow parse. */
export const previewDelay = (lastParseMs: number) => (lastParseMs > 100 ? 600 : 250);

export interface EditorDoc {
  /** Changes when another document is shown (the editor is created anew). */
  key: string | number;
  text: string;
}

interface Options {
  viewer: Viewer;
  theme: "light" | "dark";
  /** The document to show; null: no editor (nothing is open). */
  doc: EditorDoc | null;
  readOnly: boolean;
  /** The user edited the text. */
  onEdit?: (getText: () => string) => void;
  /** ⌘S. */
  onSave?: () => void;
  /** Open-thread counts of the shown file: gutter markers. */
  comments?: Count[];
  /** A comment marker in the gutter was clicked. */
  onComment?: (anchor: ThreadAnchor) => void;
}

export function useEditorPane({ viewer, theme, doc, readOnly, onEdit, onSave, comments, onComment }: Options) {
  const [open, setOpen] = useState(false);
  // Once opened, the editor stays mounted (hidden when closed): it holds the document, so unsaved text and the undo
  // history survive closing it.
  const [mounted, setMounted] = useState(false);
  const [readyKey, setReadyKey] = useState<string | number | null>(null);
  const ready = doc !== null && readyKey === doc.key;
  useEffect(() => {
    if (!open) return;
    setMounted(true);
    const id = requestAnimationFrame(() => handle.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);
  const handle = useRef<EditorHandle | null>(null);
  const opts = useRef({ viewer, onEdit, onSave, onComment });
  opts.current = { viewer, onEdit, onSave, onComment };
  const pendingGoto = useRef<number | null>(null);

  // Live preview: re-parse and re-show a while after the last edit; one run at a time.
  const preview = useRef({ timer: undefined as ReturnType<typeof setTimeout> | undefined, running: false, again: false, lastParse: 0 });
  const runPreview = useCallback(async () => {
    const p = preview.current;
    const h = handle.current;
    if (!h) return;
    if (p.running) {
      p.again = true;
      return;
    }
    p.running = true;
    try {
      const v = opts.current.viewer;
      const text = h.snapshot();
      const layout = await v.currentLayout();
      const t0 = performance.now();
      await v.open(text, layout, { keepView: true });
      p.lastParse = performance.now() - t0;
    } finally {
      p.running = false;
      if (p.again) {
        p.again = false;
        void runPreview();
      }
    }
  }, []);

  const onChange = useCallback(() => {
    const p = preview.current;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => void runPreview(), previewDelay(p.lastParse));
    // The getter is bound to this editor instance: after it is destroyed it throws instead of returning another text.
    const h = handle.current;
    if (h) opts.current.onEdit?.(() => h.getText());
  }, [runPreview]);

  // A new document: forget the old editor.
  const docKey = doc?.key;
  useEffect(() => {
    clearTimeout(preview.current.timer);
    preview.current.again = false;
  }, [docKey]);
  useEffect(() => () => clearTimeout(preview.current.timer), []);

  // The model of the shown text goes to the editor (anchors, diagnostics, completion).
  // The parsed text itself: the schema shown on the canvas may carry extra tables (removed ones of a proposal).
  const { parsed: schema, source } = viewer;
  useEffect(() => {
    if (!ready || !schema) return;
    handle.current?.setParsed(schema, source);
    if (pendingGoto.current !== null) {
      handle.current?.gotoDiagnostic(pendingGoto.current);
      pendingGoto.current = null;
    }
  }, [ready, schema, source]);

  useEffect(() => {
    if (ready) handle.current?.setComments(comments ?? []);
  }, [ready, comments, schema, source]);

  // A table selected on the canvas: show its definition, unless the user is typing.
  const { selected } = viewer;
  useEffect(() => {
    if (!open || !ready || selected.length !== 1) return;
    const h = handle.current;
    if (h && !h.hasFocus()) h.reveal(selected[0]!);
  }, [open, ready, selected]);

  const format = useCallback(async () => {
    const h = handle.current;
    if (!h) return;
    const text = h.getText();
    let formatted: string;
    try {
      formatted = await formatSchema(text);
    } catch {
      h.toast("Fix errors before formatting");
      return;
    }
    if (h.getText() !== text) return h.toast("The text changed meanwhile; try again");
    h.replaceAll(formatted);
  }, []);

  // ⌘E toggles the editor, ⌘S saves. Captured, so the editor's own keymap and the browser never see them.
  const canSave = !readOnly && onSave !== undefined;
  useEffect(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
    const onKey = (e: KeyboardEvent) => {
      if ((mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.code === "KeyE" && doc) {
        e.preventDefault();
        e.stopPropagation();
        setOpen((o) => !o);
      } else if (e.code === "KeyS" && canSave) {
        e.preventDefault();
        e.stopPropagation();
        opts.current.onSave?.();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [doc, canSave]);

  /** Moves the editor cursor to a diagnostic of the shown model (opens the editor if needed). */
  const gotoDiagnostic = useCallback((index: number) => {
    setOpen(true);
    if (handle.current) handle.current.gotoDiagnostic(index);
    else pendingGoto.current = index;
  }, []);

  const pane: ReactNode =
    mounted && doc ? (
      <EditorPane
        key={doc.key}
        ref={handle}
        initialText={doc.text}
        readOnly={readOnly}
        theme={theme}
        onChange={onChange}
        onCursorTable={(t) => opts.current.viewer.highlight(t)}
        onGotoTable={(t) => opts.current.viewer.pick(t)}
        onFormat={() => void format()}
        onCommentMarker={(a) => opts.current.onComment?.(a)}
        onReady={() => setReadyKey(doc.key)}
      />
    ) : null;

  return { open, setOpen, toggle: () => setOpen((o) => !o), pane, handle, gotoDiagnostic, format };
}
