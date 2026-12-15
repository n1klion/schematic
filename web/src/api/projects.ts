// Typed calls of the projects API (docs/api.md).

import type { Diagnostic } from "../model";
import type { AgentRef } from "./agent";
import { api } from "./client";

export type Role = "viewer" | "commenter" | "editor" | "owner";
export const ROLES: Role[] = ["viewer", "commenter", "editor", "owner"];

/** True when `role` is at least `min` (`viewer < commenter < editor < owner`). */
export const atLeast = (role: Role, min: Role) => ROLES.indexOf(role) >= ROLES.indexOf(min);

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  role: Role;
  member_count: number;
  file_count: number;
  created_at: string;
  updated_at: string;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  /** The caller's effective role (membership or share link, whichever is higher). */
  role: Role;
  created_at: string;
  updated_at: string;
  /** Number of the newest published revision, null before the first publish. */
  latest_revision: number | null;
  /** The draft differs from the latest revision. */
  has_unpublished_changes: boolean;
}

export interface FileInfo {
  id: string;
  path: string;
  version: number;
  updated_at: string;
  updated_by: string;
  /** Set when the last change was made with an API token. */
  agent: AgentRef | null;
}

export interface FileFull extends FileInfo {
  text: string;
  /** The layout JSON; "" is none. */
  layout: string;
  diagnostics: Diagnostic[];
}

export interface SavedFile {
  version: number;
  updated_at: string;
  /** Parser output for the saved text; null when only the layout was sent. */
  diagnostics: Diagnostic[] | null;
}

export interface Member {
  user: { id: string; name: string; email: string };
  role: Role;
}

export interface ShareLink {
  id: string;
  role: Role;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked: boolean;
}

export interface CreatedShareLink {
  id: string;
  role: Role;
  token: string;
  url_path: string;
}

export interface RevisionSummary {
  added: number;
  removed: number;
  changed: number;
}

export interface Revision {
  number: number;
  message: string;
  created_by: { id: string; name: string } | null;
  /** Set when it was published with an API token (`created_by` is then the token's user). */
  agent: AgentRef | null;
  /** Set when the revision was created by applying a proposal. */
  proposal: { number: number; title: string } | null;
  created_at: string;
  summary: RevisionSummary;
}

export interface RevisionDetail extends Revision {
  files: { path: string; size: number }[];
}

export interface RevisionFile {
  path: string;
  text: string;
  layout: string;
  diagnostics: Diagnostic[];
}

export type ChangeKind = "added" | "removed" | "changed" | "renamed";
export type DiffStatus = "added" | "removed" | "changed";

export interface DiffChange {
  display: string;
  kind: ChangeKind;
  object: string;
  id: string;
}

export interface DiffFile {
  path: string;
  status: DiffStatus;
  layout_changed: boolean;
  changes: DiffChange[];
}

const enc = encodeURIComponent;
const base = (id: string) => `/api/projects/${enc(id)}`;

// Projects
export const listProjects = () => api<ProjectSummary[]>("GET", "/api/projects");
export const createProject = (name: string, description?: string) =>
  api<Project>("POST", "/api/projects", { name, description });
export const getProject = (id: string) => api<Project>("GET", base(id));
export const updateProject = (id: string, patch: { name?: string; description?: string }) =>
  api<Project>("PATCH", base(id), patch);
export const deleteProject = (id: string) => api<void>("DELETE", base(id));

// Files
export const listFiles = (id: string) => api<FileInfo[]>("GET", `${base(id)}/files`);
export const createFile = (id: string, path: string, text?: string) =>
  api<FileInfo & { diagnostics: Diagnostic[] }>("POST", `${base(id)}/files`, { path, text });
export const getFile = (id: string, fileId: string) => api<FileFull>("GET", `${base(id)}/files/${enc(fileId)}`);
export const saveFile = (
  id: string,
  fileId: string,
  body: { text?: string; layout?: string; base_version: number },
  opts?: { keepalive?: boolean },
) => api<SavedFile>("PUT", `${base(id)}/files/${enc(fileId)}`, body, opts);
export const renameFile = (id: string, fileId: string, path: string) =>
  api<{ id: string; path: string; updated_at: string }>("PATCH", `${base(id)}/files/${enc(fileId)}`, { path });
export const deleteFile = (id: string, fileId: string) => api<void>("DELETE", `${base(id)}/files/${enc(fileId)}`);

// Members
export const listMembers = (id: string) => api<Member[]>("GET", `${base(id)}/members`);
export const addMember = (id: string, email: string, role: Role) => api<Member>("POST", `${base(id)}/members`, { email, role });
export const setMemberRole = (id: string, userId: string, role: Role) =>
  api<Member>("PATCH", `${base(id)}/members/${enc(userId)}`, { role });
export const removeMember = (id: string, userId: string) => api<void>("DELETE", `${base(id)}/members/${enc(userId)}`);

// Share links
export const listShareLinks = (id: string) => api<ShareLink[]>("GET", `${base(id)}/share-links`);
export const createShareLink = (id: string, role: Role, expiresInDays?: number) =>
  api<CreatedShareLink>("POST", `${base(id)}/share-links`, { role, expires_in_days: expiresInDays });
export const revokeShareLink = (id: string, linkId: string) => api<void>("DELETE", `${base(id)}/share-links/${enc(linkId)}`);

// Share (by token)
export const resolveShare = (token: string) =>
  api<{ project: { id: string; name: string }; role: Role }>("GET", `/api/share/${enc(token)}`);
export const joinShare = (token: string) => api<{ project_id: string; role: Role }>("POST", `/api/share/${enc(token)}/join`);

// Revisions
export const publishRevision = (id: string, message: string) =>
  api<Revision>("POST", `${base(id)}/revisions`, { message });
export const listRevisions = (id: string, opts?: { before?: number; limit?: number }) => {
  const q = new URLSearchParams();
  if (opts?.before !== undefined) q.set("before", String(opts.before));
  if (opts?.limit !== undefined) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return api<Revision[]>("GET", `${base(id)}/revisions${qs ? `?${qs}` : ""}`);
};
export const getRevision = (id: string, n: number) => api<RevisionDetail>("GET", `${base(id)}/revisions/${n}`);
export const getRevisionFile = (id: string, n: number, path: string) =>
  api<RevisionFile>("GET", `${base(id)}/revisions/${n}/file?path=${enc(path)}`);
/** What takes `against` (a revision number, "draft" or "previous") to revision `n`. */
export const getRevisionDiff = (id: string, n: number, against: number | "draft" | "previous" = "previous") =>
  api<{ files: DiffFile[] }>("GET", `${base(id)}/revisions/${n}/diff?against=${against}`);
export const restoreRevision = (id: string, n: number) => api<FileInfo[]>("POST", `${base(id)}/revisions/${n}/restore`);
