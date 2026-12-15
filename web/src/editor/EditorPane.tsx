import { Suspense, lazy } from "react";
import type { SchemaEditorProps } from "./SchemaEditor";

// The editor (CodeMirror) is a separate chunk, fetched when the editor is first opened.
const SchemaEditor = lazy(() => import("./SchemaEditor"));

export function EditorPane(props: SchemaEditorProps) {
  return (
    <Suspense
      fallback={
        <div className="editor-pane">
          <div className="list-note">Loading editor…</div>
        </div>
      }
    >
      <SchemaEditor {...props} />
    </Suspense>
  );
}
