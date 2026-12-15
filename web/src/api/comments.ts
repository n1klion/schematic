// Typed calls of the comments API (docs/api.md, "Comments").

import type { AgentRef } from "./agent";
import { api } from "./client";

/** Whether the anchor of a thread still exists in the file's current draft. */
export type AnchorStatus = "ok" | "missing_column" | "missing_table" | "missing_file";
export type ThreadStatus = "open" | "resolved" | "all";

export interface UserRef {
  id: string;
  name: string;
}

export interface Comment {
  id: string;
  /** Null once the user is deleted. */
  author: UserRef | null;
  /** Set when the comment was written with an API token. */
  agent: AgentRef | null;
  /** Null for a deleted comment. */
  body: string | null;
  created_at: string;
  edited_at: string | null;
  deleted: boolean;
}

export interface ThreadAnchor {
  /** A table id (`db.users`). */
  table: string;
  /** A column name; null: the table itself. */
  column: string | null;
}

export interface Thread {
  id: string;
  /** Null when the file was deleted (`path` keeps the last path). */
  file_id: string | null;
  file_path: string;
  anchor: ThreadAnchor;
  anchor_status: AnchorStatus;
  created_by: UserRef | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by: UserRef | null;
  last_activity_at: string;
  comments: Comment[];
}

/** Open threads of one anchor (for markers). */
export interface Count {
  file_id: string | null;
  table: string;
  column: string | null;
  open: number;
}

export interface ListOptions {
  file_id?: string;
  status?: ThreadStatus;
  anchor_status?: AnchorStatus;
}

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/comments`;

function query(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Threads with their comments, newest activity first. `status` defaults to open on the server. */
export const listThreads = (projectId: string, opts: ListOptions = {}) =>
  api<Thread[]>("GET", `${base(projectId)}${query({ ...opts })}`);

/** Open threads per anchor, optionally of one file; no parsing on the server. */
export const getCounts = (projectId: string, fileId?: string) =>
  api<Count[]>("GET", `${base(projectId)}/counts${query({ file_id: fileId })}`);

export const createThread = (projectId: string, body: { file_id: string; table: string; column?: string | null; body: string }) =>
  api<Thread>("POST", base(projectId), body);

export const addReply = (projectId: string, threadId: string, body: string) =>
  api<Comment>("POST", `${base(projectId)}/${encodeURIComponent(threadId)}/replies`, { body });

export const editComment = (projectId: string, threadId: string, commentId: string, body: string) =>
  api<Comment>("PATCH", `${base(projectId)}/${encodeURIComponent(threadId)}/${encodeURIComponent(commentId)}`, { body });

export const deleteComment = (projectId: string, threadId: string, commentId: string) =>
  api<void>("DELETE", `${base(projectId)}/${encodeURIComponent(threadId)}/${encodeURIComponent(commentId)}`);

export const resolveThread = (projectId: string, threadId: string) =>
  api<Thread>("POST", `${base(projectId)}/${encodeURIComponent(threadId)}/resolve`);

export const reopenThread = (projectId: string, threadId: string) =>
  api<Thread>("POST", `${base(projectId)}/${encodeURIComponent(threadId)}/reopen`);
