import { DEFAULT_LEGEND, type LegendLabels } from "../project/compare";
import type { MarkCounts } from "../render/highlights";
import { dark, light } from "../render/theme";

/** What the colors of the visual diff on the canvas mean, with the counts of tables. */
export function DiffLegend({ marks, theme, labels = DEFAULT_LEGEND }: { marks: MarkCounts; theme: "light" | "dark"; labels?: LegendLabels }) {
  const colors = (theme === "dark" ? dark : light).diff;
  const items = [
    { key: "added", n: marks.added, color: colors.added },
    { key: "modified", n: marks.modified, color: colors.modified },
    { key: "removed", n: marks.removed, color: colors.removed },
  ] as const;
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 flex gap-3 rounded-lg border bg-card px-2.5 py-1 text-xs" aria-label="Legend of the visual diff">
      {items.map((i) => (
        <span key={i.key} className="inline-flex items-center gap-1.5" title={`${labels[i.key]}: tables`}>
          <span className="size-2.5 rounded-xs" style={{ background: i.color }} />
          {labels[i.key]} {i.n}
        </span>
      ))}
    </div>
  );
}
