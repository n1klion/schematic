import type { ReactNode } from "react";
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
  /** Overlays on the canvas (banners, empty states). */
  overlay?: ReactNode;
  /** Modals and other siblings of the layout. */
  children?: ReactNode;
}

/** The viewer layout: header | sidebar | canvas | inspector. */
export function ViewerShell({ viewer: v, header, sidebarTop, sidebarBottom, panel, overlay, children }: Props) {
  const classes = ["app", v.sidebarOpen ? "" : "sidebar-closed", v.inspectorOpen || panel ? "inspector-open" : ""];
  return (
    <div className={classes.join(" ").trim()}>
      <header>
        <button className="icon" onClick={() => v.setSidebarOpen(!v.sidebarOpen)} title="Toggle sidebar" aria-pressed={v.sidebarOpen}>
          ☰
        </button>
        {header}
      </header>
      <aside className="sidebar">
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
      <main className="canvas-wrap">
        <canvas ref={v.canvasRef} className="diagram" />
        {overlay}
      </main>
      <aside className="inspector">
        {panel ??
          (v.schema && v.inspectorOpen && (
          <Inspector schema={v.schema} selected={v.selected} selectedRef={v.selRef} available={v.available} onSelectTable={v.pick} />
          ))}
      </aside>
      {children}
    </div>
  );
}
