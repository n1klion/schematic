import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import { PanelLeft } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Inspector } from "../ui/Inspector";
import { Sidebar } from "../ui/Sidebar";
import type { Viewer } from "./useViewer";

interface Props {
  viewer: Viewer;
  /** Header content after the sidebar toggle. */
  header: ReactNode;
  /** Sidebar content above the table tree (the file list). */
  sidebarTop?: ReactNode;
  /** Sidebar content below the table tree (diagnostics). */
  sidebarBottom?: ReactNode;
  /** Replaces the inspector in the right column (the revision history). */
  panel?: ReactNode;
  /** The code editor, shown left of the canvas with a draggable splitter. */
  editor?: ReactNode;
  /** The editor column is shown (the editor stays mounted while hidden). */
  editorOpen?: boolean;
  /** Start a comment from the inspector (table, or table + column); undefined: the user cannot comment. */
  onComment?: (table: number, column: number | null) => void;
  /** Overlays on the canvas (banners, empty states). */
  overlay?: ReactNode;
  /** Extra class of the layout (a wider right column for the proposal review). */
  className?: string;
  /** Modals and other siblings of the layout. */
  children?: ReactNode;
}

const WIDTH_KEY = "schematic.editor.width";
const MIN_EDITOR = 280;

const storedWidth = () => {
  const n = Number(localStorage.getItem(WIDTH_KEY));
  return Number.isFinite(n) && n >= MIN_EDITOR ? n : 520;
};

/** The viewer layout: header | sidebar | [editor | canvas] | inspector. */
export function ViewerShell({ viewer: v, header, sidebarTop, sidebarBottom, panel, editor, editorOpen, onComment, overlay, className, children }: Props) {
  const [width, setWidth] = useState(storedWidth);
  const work = useRef<HTMLDivElement>(null);
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const box = work.current!.getBoundingClientRect();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let w = width;
    const move = (ev: globalThis.PointerEvent) => {
      w = Math.round(Math.max(MIN_EDITOR, Math.min(ev.clientX - box.left, box.width - 160)));
      setWidth(w);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      localStorage.setItem(WIDTH_KEY, String(w));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const classes = ["app", v.sidebarOpen ? "" : "sidebar-closed", v.inspectorOpen || panel ? "inspector-open" : "", className ?? ""];
  return (
    <div className={classes.filter(Boolean).join(" ")}>
      <header className="col-span-full flex h-11 min-w-0 items-center gap-2 border-b bg-card px-3">
        <IconButton label="Toggle sidebar" pressed={v.sidebarOpen} onClick={() => v.setSidebarOpen(!v.sidebarOpen)}>
          <PanelLeft />
        </IconButton>
        {header}
      </header>
      <aside className="sidebar bg-card">
        <div className="sidebar-col">
          {sidebarTop}
          <div className="sidebar-tree">
            {v.schema && v.index && (
              <Sidebar
                schema={v.schema}
                tables={v.tables}
                index={v.index}
                selected={v.selected}
                diagram={v.diagram}
                onDiagram={v.switchDiagram}
                onPick={v.pick}
                onLeaveSearch={v.leaveSearch}
                focusSearch={v.focusSearch}
              />
            )}
          </div>
          {sidebarBottom}
        </div>
      </aside>
      <div className="workspace" ref={work}>
        {editor && (
          <>
            <div className="editor-col" style={{ width }} hidden={!editorOpen}>
              {editor}
            </div>
            <div className="splitter" hidden={!editorOpen} role="separator" aria-orientation="vertical" title="Drag to resize" onPointerDown={drag} />
          </>
        )}
        <main className="canvas-wrap">
          <canvas ref={v.canvasRef} className="diagram" />
          {overlay}
        </main>
      </div>
      <aside className="inspector bg-card">
        {panel ??
          (v.schema && v.inspectorOpen && (
          <Inspector schema={v.schema} selected={v.selected} selectedRef={v.selRef} available={v.available} onSelectTable={v.pick} onComment={onComment} />
          ))}
      </aside>
      {children}
    </div>
  );
}
