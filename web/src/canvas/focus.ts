// Focus mode: which tables stay undimmed next to the selection.

import { type Instances, LINE_WORDS } from "../render/scene";

/**
 * Slots linked to the selection by a line and not selected themselves; with a selected relationship (`ref`, a line
 * instance index), its two tables. Port of MongoGram's `applyHighlight`: everything else is dimmed.
 */
export function relatedSlots(lines: Instances | null, selected: ReadonlySet<number>, ref: number | null): Set<number> {
  const out = new Set<number>();
  if (!lines) return out;
  if (ref !== null) {
    if (ref >= 0 && ref < lines.count) {
      out.add(lines.u32[ref * LINE_WORDS]!);
      out.add(lines.u32[ref * LINE_WORDS + 2]!);
    }
    return out;
  }
  if (selected.size === 0) return out;
  for (let k = 0; k < lines.count; k++) {
    const a = lines.u32[k * LINE_WORDS]!;
    const b = lines.u32[k * LINE_WORDS + 2]!;
    const sa = selected.has(a);
    if (sa !== selected.has(b)) out.add(sa ? b : a);
  }
  return out;
}
