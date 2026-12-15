// Pure helpers of the proposals UI.

import type { ConflictReason, FileChange, Proposal, ProposalItem, ProposalStatus } from "../api/proposals";

/** "+2 ~1 −0": files added, modified and deleted. */
export function filesSummary(f: { added: number; modified: number; deleted: number }): string {
  return `+${f.added} ~${f.modified} −${f.deleted}`;
}

/** The counts of a detail's file list, in the shape of a list item. */
export function countFiles(files: Proposal["files"]): ProposalItem["files"] {
  const c = { added: 0, modified: 0, deleted: 0 };
  for (const f of files) c[f.change]++;
  return c;
}

export const STATUS_LABEL: Record<ProposalStatus, string> = {
  open: "Open",
  applied: "Applied",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

/** The one-character marker of a file change. */
export const CHANGE_MARK: Record<FileChange, string> = { added: "+", modified: "~", deleted: "−" };

/** What a conflict means, in a sentence fragment. */
export function conflictText(reason: ConflictReason | string): string {
  switch (reason) {
    case "draft_changed":
      return "changed in the draft after the base revision";
    case "published_changed":
      return "the latest revision differs from the base";
    default:
      return reason || "conflicts with the draft";
  }
}

/** True when the proposal can be changed by the user: open, and the author or an editor. */
export function canModify(p: Pick<Proposal, "status" | "author">, userId: string | null, mayEdit: boolean, mayComment: boolean): boolean {
  if (p.status !== "open") return false;
  return mayEdit || (mayComment && userId !== null && p.author?.id === userId);
}

/** Whether `path` is still a path of the proposal's files (after a revert it is not). */
export const hasFile = (p: Pick<Proposal, "files">, path: string | null): boolean => path !== null && p.files.some((f) => f.path === path);
