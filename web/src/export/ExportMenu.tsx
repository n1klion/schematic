import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Viewer } from "../viewer/useViewer";
import { fail, warn } from "../ui/notify";
import { type ImageFormat, type TextFormat, exportFileName } from "./options";
import { type TextExport, diagnosticsNotice, downloadBlob, engineSupport } from "./text";

interface Props {
  viewer: Viewer;
  /** The theme the app shows now: the default of an image export. */
  theme: "light" | "dark";
  /** `<project>-<file-stem>[-r<n>]`: the file name of every export, without the extension. */
  baseName: string;
  /** Generates SQL or Mongoose code of the shown file; null when there is no file to export. */
  generate: ((format: TextFormat) => Promise<TextExport>) | null;
}

// The options dialog (and with it the form controls and the exporters) is fetched when first opened.
const ImageExportDialog = lazy(() => import("./ImageExportDialog").then((m) => ({ default: m.ImageExportDialog })));

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const SHORTCUT = isMac ? "⇧⌘E" : "Ctrl+Shift+E";

/** The Export menu: PNG and SVG images (with an options dialog), SQL DDL and Mongoose schemas. Cmd/Ctrl+Shift+E opens it. */
export function ExportMenu({ viewer, theme, baseName, generate }: Props) {
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState<ImageFormat | null>(null);
  const [busy, setBusy] = useState<TextFormat | null>(null);
  const { schema } = viewer;
  const support = engineSupport(schema);
  const ready = schema !== null && viewer.tables.length > 0;

  const readyRef = useRef(ready);
  readyRef.current = ready;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyE" || !(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.defaultPrevented) return;
      e.preventDefault();
      // Not over another dialog, and only when there is a diagram to export.
      if (!readyRef.current || document.querySelector("[role=dialog], .modal-backdrop")) return;
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const run = async (format: TextFormat) => {
    if (!generate || busy) return;
    setBusy(format);
    const name = exportFileName(baseName, format);
    try {
      const r = await generate(format);
      downloadBlob(new Blob([r.text], { type: "text/plain;charset=utf-8" }), name);
      const notice = diagnosticsNotice(r);
      if (notice) void warn(notice);
    } catch (e) {
      void fail({ title: `Could not export ${name}`, description: e instanceof Error ? e.message : "Something went wrong." });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" disabled={!ready} title={`Export the diagram or the schema (${SHORTCUT})`} aria-keyshortcuts="Control+Shift+E Meta+Shift+E">
            <Download />
            Export
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuItem onSelect={() => setImage("png")}>
            PNG image…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setImage("svg")}>SVG image…</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!generate || !support.sql || busy !== null} title={support.sql ? undefined : "This file has no PostgreSQL or ClickHouse database"} onSelect={() => void run("sql")}>
            SQL DDL
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!generate || !support.mongoose || busy !== null} title={support.mongoose ? undefined : "This file has no MongoDB database"} onSelect={() => void run("mongoose")}>
            Mongoose schemas
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {image && (
        <Suspense fallback={null}>
          <ImageExportDialog format={image} viewer={viewer} theme={theme} baseName={baseName} onClose={() => setImage(null)} />
        </Suspense>
      )}
    </>
  );
}
