// Pure helpers on threads: anchors, grouping and filtering of the project-wide list, permissions.

import type { AnchorStatus, Comment, Thread, ThreadAnchor } from "../api/comments";
import { type Role, atLeast } from "../api/projects";

/** Which thread a panel shows: an anchor in a file (the file may be gone). */
export interface AnchorRef {
  fileId: string | null;
  filePath: string;
  /** A table id. */
  table: string;
  column: string | null;
  status: AnchorStatus;
}

/** `table` or `table.column`. */
export const anchorLabel = (a: ThreadAnchor): string => (a.column === null ? a.table : `${a.table}.${a.column}`);

export const anchorOf = (t: Thread): AnchorRef => ({
  fileId: t.file_id,
  filePath: t.file_path,
  table: t.anchor.table,
  column: t.anchor.column,
  status: t.anchor_status,
});

/** An anchor on the canvas or in the editor of the open file. */
export const anchorIn = (fileId: string, filePath: string, a: ThreadAnchor): AnchorRef => ({
  fileId,
  filePath,
  table: a.table,
  column: a.column,
  status: "ok",
});

/** The threads of an anchor; a thread of a deleted file is told apart by its path. */
export function threadsOfAnchor(threads: readonly Thread[], a: AnchorRef): Thread[] {
  return threads.filter(
    (t) => t.file_id === a.fileId && (a.fileId !== null || t.file_path === a.filePath) && t.anchor.table === a.table && t.anchor.column === a.column,
  );
}

/** Why a thread has lost its anchor; null while the anchor exists. */
export function orphanReason(status: AnchorStatus, column: string | null = null): string | null {
  switch (status) {
    case "ok":
      return null;
    case "missing_column":
      return column === null ? "This column no longer exists in the draft" : `Column "${column}" no longer exists in the draft`;
    case "missing_table":
      return "This table no longer exists in the draft";
    case "missing_file":
      return "This file was deleted";
  }
}

/** A short badge text of a lost anchor. */
export const orphanBadge = (status: AnchorStatus): string | null =>
  status === "ok" ? null : status === "missing_column" ? "column gone" : status === "missing_table" ? "table gone" : "file deleted";

export const liveComments = (t: Thread): Comment[] => t.comments.filter((c) => !c.deleted);

export const replyCount = (t: Thread): number => Math.max(0, liveComments(t).length - 1);

/** The first live comment, one line, cut to `max` characters. */
export function excerpt(t: Thread, max = 110): string {
  const body = liveComments(t)[0]?.body ?? "";
  const one = body.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

export type Tab = "open" | "resolved" | "all";

export interface ListFilter {
  tab: Tab;
  orphanedOnly: boolean;
}

export function filterThreads(threads: readonly Thread[], f: ListFilter): Thread[] {
  return threads.filter((t) => {
    if (f.tab === "open" && t.resolved_at !== null) return false;
    if (f.tab === "resolved" && t.resolved_at === null) return false;
    return !f.orphanedOnly || t.anchor_status !== "ok";
  });
}

export interface AnchorGroup {
  anchor: ThreadAnchor;
  status: AnchorStatus;
  /** Newest activity first. */
  threads: Thread[];
  lastActivity: string;
}

export interface FileGroup {
  fileId: string | null;
  path: string;
  anchors: AnchorGroup[];
}

/** Threads grouped by file (sorted by path), then by anchor (the one with the newest activity first). */
export function groupThreads(threads: readonly Thread[]): FileGroup[] {
  const files = new Map<string, FileGroup & { byAnchor: Map<string, AnchorGroup> }>();
  for (const t of threads) {
    const fkey = t.file_id ?? `path:${t.file_path}`;
    let file = files.get(fkey);
    if (!file) {
      file = { fileId: t.file_id, path: t.file_path, anchors: [], byAnchor: new Map() };
      files.set(fkey, file);
    }
    const akey = `${t.anchor.table}\u0000${t.anchor.column ?? ""}`;
    let group = file.byAnchor.get(akey);
    if (!group) {
      group = { anchor: t.anchor, status: t.anchor_status, threads: [], lastActivity: t.last_activity_at };
      file.byAnchor.set(akey, group);
      file.anchors.push(group);
    }
    group.threads.push(t);
    if (t.last_activity_at > group.lastActivity) group.lastActivity = t.last_activity_at;
  }
  const out = [...files.values()].map(({ byAnchor: _, ...f }) => f);
  for (const f of out) {
    for (const a of f.anchors) a.threads.sort((x, y) => (x.last_activity_at < y.last_activity_at ? 1 : x.last_activity_at > y.last_activity_at ? -1 : 0));
    f.anchors.sort((x, y) => (x.lastActivity < y.lastActivity ? 1 : x.lastActivity > y.lastActivity ? -1 : anchorLabel(x.anchor).localeCompare(anchorLabel(y.anchor))));
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Open threads first, then resolved ones (each keeps its order). */
export function openFirst(threads: readonly Thread[]): { open: Thread[]; resolved: Thread[] } {
  return { open: threads.filter((t) => t.resolved_at === null), resolved: threads.filter((t) => t.resolved_at !== null) };
}

// --- Permissions (mirror docs/api.md; the server has the last word) ---------------------------------------------

export interface Who {
  userId: string | null;
  role: Role;
}

/** Create threads, reply: a signed-in commenter or better (share links never give more than viewer). */
export const canComment = (w: Who): boolean => w.userId !== null && atLeast(w.role, "commenter");

export const canEditComment = (w: Who, c: Comment): boolean => canComment(w) && !c.deleted && c.author?.id === w.userId;

export const canDeleteComment = (w: Who, c: Comment): boolean => canComment(w) && !c.deleted && (c.author?.id === w.userId || atLeast(w.role, "editor"));

export const canResolve = (w: Who, t: Thread): boolean => canComment(w) && (t.created_by?.id === w.userId || atLeast(w.role, "editor"));
