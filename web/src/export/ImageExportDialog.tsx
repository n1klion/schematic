import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Viewer } from "../viewer/useViewer";
import { exportBounds } from "./bounds";
import { type ImageFormat, type ImageOptions, SHADOW_MAX_TABLES, defaultImageOptions, exportFileName } from "./options";
import { scoped } from "./snapshot";
import { downloadBlob } from "./text";
import { SCALES, checkSize, maxScale } from "./tiling";

interface Props {
  format: ImageFormat;
  viewer: Viewer;
  /** The theme the app shows now: the default of the export. */
  theme: "light" | "dark";
  /** The file name without its extension. */
  baseName: string;
  onClose: () => void;
}

/** A row of the form: a label and the controls. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] items-center gap-3">
      <span className="text-sm text-muted-foreground">{label}</span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

const group = (value: string, onChange: (v: string) => void, items: [string, string, boolean?][], label: string) => (
  <ToggleGroup type="single" variant="outline" size="sm" value={value} onValueChange={(v) => v && onChange(v)} aria-label={label}>
    {items.map(([v, text, disabled]) => (
      <ToggleGroupItem key={v} value={v} disabled={disabled} className="px-3 text-xs">
        {text}
      </ToggleGroupItem>
    ))}
  </ToggleGroup>
);

const fmt = (n: number) => n.toLocaleString("en-US");

/** The options of a PNG or SVG export of the shown diagram, and the export itself. */
export function ImageExportDialog({ format, viewer, theme, baseName, onClose }: Props) {
  // The diagram as it is when the dialog opens.
  const [source] = useState(() => viewer.exportSource());
  const [o, setO] = useState<ImageOptions>(() => ({ ...defaultImageOptions(format, theme), scope: (source?.selected.length ?? 0) > 0 ? "selection" : "all" }));
  const set = <K extends keyof ImageOptions>(k: K, v: ImageOptions[K]) => setO((p) => ({ ...p, [k]: v }));
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const selectedCount = source?.selected.length ?? 0;
  const hasBadges = (source?.snapshot.badges.length ?? 0) > 0;

  // The exporters are loaded on demand; start while the user picks options.
  useEffect(() => {
    void import("./image");
    return () => abort.current?.abort();
  }, []);

  const scope = useMemo(() => (source ? scoped(source.snapshot, source.selected, o.scope) : null), [source, o.scope]);
  const bounds = useMemo(() => (scope ? exportBounds(scope, { badges: o.badges && hasBadges }) : null), [scope, o.badges, hasBadges]);
  const best = bounds ? maxScale(bounds.w, bounds.h) : 0;
  const size = bounds ? checkSize(bounds.w, bounds.h, o.format === "png" ? o.scale : 1) : null;
  // A scale that does not fit is replaced by the largest one that does.
  useEffect(() => {
    if (o.format === "png" && best > 0 && o.scale > best) setO((p) => ({ ...p, scale: best as ImageOptions["scale"] }));
  }, [best, o.format, o.scale]);

  const run = async () => {
    if (!source || !bounds) return;
    const ctl = new AbortController();
    abort.current = ctl;
    setBusy(true);
    setError(null);
    setProgress(null);
    try {
      const { exportImage } = await import("./image");
      const blob = await exportImage({
        snapshot: source.snapshot,
        selected: source.selected,
        options: { ...o, badges: o.badges && hasBadges },
        title: baseName,
        onProgress: (done, total) => setProgress([done, total]),
        signal: ctl.signal,
      });
      downloadBlob(blob, exportFileName(baseName, o.format));
      onClose();
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError(e instanceof Error ? e.message : "The export failed.");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const png = o.format === "png";
  // The pixel limits only apply to PNG; an SVG of any size can be exported.
  const tooLarge = png && size !== null && !size.ok;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => busy && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Export {png ? "PNG" : "SVG"}</DialogTitle>
          <DialogDescription>{png ? "A raster image, rendered like the canvas at full detail." : "A vector image: cards, icons, text and lines as editable shapes."}</DialogDescription>
        </DialogHeader>
        {!source || !bounds ? (
          <p className="text-sm text-muted-foreground">There is nothing to export: the diagram has no tables.</p>
        ) : (
          <div className="grid gap-4">
            <Row label="Area">
              {group(o.scope, (v) => set("scope", v as ImageOptions["scope"]), [["all", `Whole diagram (${source.snapshot.tables.length})`], ["selection", `Selection (${selectedCount})`, selectedCount === 0]], "Area")}
            </Row>
            {png && (
              <Row label="Scale">
                {group(String(o.scale), (v) => set("scale", Number(v) as ImageOptions["scale"]), SCALES.map((s) => [String(s), `${s}x`, !checkSize(bounds.w, bounds.h, s).ok]), "Scale")}
              </Row>
            )}
            <Row label="Theme">{group(o.theme, (v) => set("theme", v as ImageOptions["theme"]), [["light", "Light"], ["dark", "Dark"]], "Theme")}</Row>
            <Row label="Background">
              <Label className="gap-2 font-normal">
                <Checkbox checked={o.transparent} onCheckedChange={(c) => set("transparent", c === true)} />
                Transparent
              </Label>
            </Row>
            <Row label="Comments">
              <Label className="gap-2 font-normal">
                <Checkbox checked={o.badges && hasBadges} disabled={!hasBadges} onCheckedChange={(c) => set("badges", c === true)} />
                Include comment badges{hasBadges ? "" : " (none in this file)"}
              </Label>
            </Row>
            <p className={tooLarge ? "text-sm text-destructive" : "text-sm text-muted-foreground"} role={tooLarge ? "alert" : undefined}>
              {tooLarge
                ? `Too large for PNG at ${o.scale}x: ${fmt(size!.width)} x ${fmt(size!.height)} px, ${size!.reason}. Export a selection or use SVG.`
                : png
                  ? `${fmt(size!.width)} x ${fmt(size!.height)} px${best > 0 && best < SCALES[SCALES.length - 1]! ? ` (up to ${best}x fits for this diagram)` : ""}`
                  : `${fmt(bounds.w)} x ${fmt(bounds.h)} units${scope && scope.tables.length > SHADOW_MAX_TABLES ? `. Card shadows are left out of SVGs with over ${SHADOW_MAX_TABLES} tables.` : ""}`}
            </p>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => (busy ? abort.current?.abort() : onClose())}>
            Cancel
          </Button>
          <Button onClick={run} disabled={busy || !source || !bounds || tooLarge}>
            {busy ? (progress ? `Rendering ${progress[0]}/${progress[1]}…` : "Rendering…") : "Export"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
