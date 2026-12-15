import { Suspense, lazy } from "react";
import type { SchemaEditorProps } from "./SchemaEditor";

// The editor (CodeMirror) is a separate chunk, fetched when the editor is first opened.
const SchemaEditor = lazy(() => import("./SchemaEditor"));

export function EditorPane(props: SchemaEditorProps) {
  return (
    <Suspense
      fallback={
        <div className="relative flex min-w-0 flex-1 flex-col bg-background">
          <div className="px-1 text-muted-foreground">Loading editor…</div>
        </div>
      }
    >
      <SchemaEditor {...props} />
    </Suspense>
  );
}
