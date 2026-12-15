// Pure helpers of the revision history UI.

import type { ChangeKind, DiffFile, DiffStatus, RevisionSummary } from "../api/projects";

/** "+1 −0 ~2": paths added, removed and changed against the previous revision. */
export function formatSummary(s: RevisionSummary): string {
  return `+${s.added} −${s.removed} ~${s.changed}`;
}

export interface DiffLine {
  kind: ChangeKind;
  text: string;
}

export interface DiffGroupFile {
  path: string;
  lines: DiffLine[];
}

export interface DiffGroup {
  status: DiffStatus;
  label: string;
  files: DiffGroupFile[];
}

const GROUPS: { status: DiffStatus; label: string }[] = [
  { status: "added", label: "Added files" },
  { status: "changed", label: "Changed files" },
  { status: "removed", label: "Removed files" },
];

/** Groups per-file diffs by status (added, changed, removed; empty groups dropped), one line per change. */
export function groupDiff(files: DiffFile[]): DiffGroup[] {
  return GROUPS.map(({ status, label }) => ({
    status,
    label,
    files: files
      .filter((f) => f.status === status)
      .map((f) => {
        const lines: DiffLine[] = f.changes.map((c) => ({ kind: c.kind, text: c.display }));
        if (f.layout_changed) lines.push({ kind: "changed", text: "~ layout" });
        return { path: f.path, lines };
      }),
  })).filter((g) => g.files.length > 0);
}
