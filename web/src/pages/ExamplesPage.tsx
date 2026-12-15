import { useEffect, useState } from "react";
import { examples } from "../examples";
import { type EditorDoc, useEditorPane } from "../editor/useEditorPane";
import { ThemeToggle } from "../ui/ThemeToggle";
import { AuthMenu } from "../ui/AuthMenu";
import type { Env } from "../ui/env";
import { Link } from "../router";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { exportText, useViewer } from "../viewer/useViewer";
import { ExportMenu } from "../export/ExportMenu";
import { exportBaseName } from "../export/options";
import { fromWasm } from "../export/text";
import { ViewerShell } from "../viewer/ViewerShell";
import { ArrangeMenu } from "../viewer/ArrangeMenu";

const src = new URLSearchParams(location.search).get("src");

/** The example viewer: bundled example schemas, or any URL via `?src=`. */
export function ExamplesPage({ env }: { env: Env }) {
  const v = useViewer(env.theme.effective);
  const [name, setName] = useState(src ?? "shop-postgres");
  const { open, setError } = v;
  // The source is shown read-only next to the diagram.
  const [doc, setDoc] = useState<EditorDoc | null>(null);
  const editor = useEditorPane({ viewer: v, theme: env.theme.effective, doc, readOnly: true });

  useEffect(() => {
    let cancelled = false;
    const t0 = performance.now();
    (async () => {
      const text = name === src ? await (await fetch(src)).text() : (examples[name] ?? "");
      if (cancelled) return;
      setDoc({ key: name, text });
      await open(text, "", { timings: { fetch: performance.now() - t0 } });
    })().catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [name, open, setError]);

  const { schema, timings, selected, error, source } = v;
  const baseName = exportBaseName("examples", name === src ? new URL(src!, location.href).pathname : name, null);
  return (
    <ViewerShell
      viewer={v}
      editor={editor.pane}
      editorOpen={editor.open}
      header={
        <>
          <Link to="/" className="text-base font-semibold tracking-tight">
            Schematic
          </Link>
          <Select value={name} onValueChange={setName}>
            <SelectTrigger size="sm" aria-label="Example">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[...Object.keys(examples), ...(src ? [src] : [])].map((k) => (
                <SelectItem key={k} value={k}>
                  {k}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {schema && (
            <span className="truncate text-xs text-muted-foreground" data-testid="stats">
              {schema.tables.length} tables · {schema.refs.length} refs · {schema.diagnostics.length} diagnostics ·{" "}
              {Object.entries(timings)
                .map(([k, t]) => `${k} ${t.toFixed(1)} ms`)
                .join(" · ")}
            </span>
          )}
          {doc && (
            <Button variant={editor.open ? "secondary" : "outline"} size="sm" aria-pressed={editor.open} title="Show the source (read only)" onClick={editor.toggle}>
              Editor
            </Button>
          )}
          <ArrangeMenu viewer={v} saves={false} />
          <ExportMenu viewer={v} theme={env.theme.effective} baseName={baseName} generate={source ? async (format) => fromWasm(await exportText(source, format)) : null} />
          {selected.length > 0 && <span data-testid="selection">{selected.length} selected</span>}
          {error && <span className="text-sm text-destructive">{error}</span>}
          <ThemeToggle pref={env.theme.pref} onChange={env.theme.setPref} />
          <AuthMenu user={env.auth.user} onUser={env.auth.setUser} onSignOut={env.auth.signOut} />
        </>
      }
    />
  );
}
