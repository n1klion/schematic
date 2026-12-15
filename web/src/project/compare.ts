// Pure logic of the visual revision diff: which version is the base of a comparison, how it is worded, and how the
// per-path diff of the API becomes marks in the file list.
//
// Direction: the canvas always shows one version (the open revision, or the draft) and marks how it differs from the
// base: added = in the shown version only, removed (a ghost) = in the base only.

import type { DiffFile, DiffStatus } from "../api/projects";
import type { CompareTarget } from "../router";

/** The base of a comparison as the API names it: a revision number or the draft. */
export type BaseRef = number | "draft";

/** The target as it applies to revision `viewing`: null when there is nothing to compare (revision 1 has no previous one; a revision is not compared with itself). */
export function effectiveTarget(target: CompareTarget | null, viewing: number): CompareTarget | null {
  if (!target) return null;
  if (target.kind === "previous") return viewing > 1 ? target : null;
  if (target.kind === "revision") return target.number === viewing ? null : target;
  return target;
}

/** The version the target names, for revision `viewing` (which must have a base, see `effectiveTarget`). */
export function baseRef(target: CompareTarget, viewing: number): BaseRef {
  if (target.kind === "previous") return viewing - 1;
  return target.kind === "draft" ? "draft" : target.number;
}

/** True when the base is older than the shown revision (the marks read as "what changed since"). */
export const baseIsOlder = (base: BaseRef, viewing: number): boolean => base !== "draft" && base < viewing;

const rev = (n: number) => `r${n}`;

/** The headline of a comparison, e.g. "Changes in r5 since r4" or "Draft vs r5". */
export function compareTitle(target: CompareTarget, viewing: number): string {
  const base = baseRef(target, viewing);
  if (base === "draft") return `Draft vs ${rev(viewing)}`;
  return baseIsOlder(base, viewing) ? `Changes in ${rev(viewing)} since ${rev(base)}` : `${rev(viewing)} vs newer ${rev(base)}`;
}

/** One sentence on what the colors mean for this comparison. */
export function compareHint(target: CompareTarget, viewing: number): string {
  const base = baseRef(target, viewing);
  if (base === "draft") return `Showing ${rev(viewing)}. Marks are what restoring it would change in the draft.`;
  if (baseIsOlder(base, viewing)) return `Showing ${rev(viewing)}. Green and amber were added or changed since ${rev(base)}; red was removed.`;
  return `Showing ${rev(viewing)}. Marks are how it differs from ${rev(base)}: red ghosts exist only in ${rev(base)}.`;
}

/** The legend words of the canvas for a comparison (tables new / changed / removed). */
export interface LegendLabels {
  added: string;
  modified: string;
  removed: string;
}

export const DEFAULT_LEGEND: LegendLabels = { added: "New", modified: "Changed", removed: "Removed" };

export function legendLabels(target: CompareTarget, viewing: number): LegendLabels {
  const base = baseRef(target, viewing);
  if (base === "draft") return { added: "Not in draft", modified: "Differs from draft", removed: "Only in draft" };
  if (baseIsOlder(base, viewing)) return DEFAULT_LEGEND;
  return { added: `Not in ${rev(base)}`, modified: `Differs from ${rev(base)}`, removed: `Only in ${rev(base)}` };
}

export type FileMark = "added" | "changed" | "removed";

export const FILE_MARK_SYMBOL: Record<FileMark, string> = { added: "+", changed: "~", removed: "−" };

const INVERT: Record<DiffStatus, FileMark> = { added: "removed", removed: "added", changed: "changed" };

/**
 * Marks for the files shown in a list. `diff` is the API diff: what takes its `against` side to its revision. For an
 * opened revision it applies as is (a path only in the revision is added, one only in the base is removed); the
 * draft against its latest revision uses `against=draft` on that revision, which is the opposite way, so `invert`.
 * `marks` is for the paths of `files`; `removed` lists the paths of the diff that `files` lacks and that are removed
 * (the files of the base the shown version does not have).
 */
export function markFiles(files: { path: string }[], diff: DiffFile[] | null, invert = false): { marks: Map<string, FileMark>; removed: string[] } {
  const marks = new Map<string, FileMark>();
  const removed: string[] = [];
  if (!diff) return { marks, removed };
  const have = new Set(files.map((f) => f.path));
  for (const d of diff) {
    const mark = invert ? INVERT[d.status] : d.status;
    if (have.has(d.path)) marks.set(d.path, mark);
    else if (mark === "removed") removed.push(d.path);
  }
  removed.sort();
  return { marks, removed };
}
