// Typed calls of the proposals API (docs/api.md, "Proposals").

import type { Diagnostic } from "../model";
import type { AgentRef } from "./agent";
import { api } from "./client";
import type { DiffFile } from "./projects";

export type ProposalStatus = "open" | "applied" | "rejected" | "withdrawn";
export type ProposalFilter = "open" | "closed" | "all";
export type FileChange = "added" | "modified" | "deleted";
export type ConflictReason = "draft_changed" | "published_changed";

export interface Person {
  id: string;
  name: string;
}

interface ProposalBase {
  number: number;
  title: string;
  status: ProposalStatus;
  /** The revision the files were written against; null: the empty project. */
  base_revision: number | null;
  /** Null once the user is deleted. */
  author: Person | null;
  /** Set when the proposal was made with an API token. */
  agent: AgentRef | null;
  created_at: string;
  updated_at: string;
  /** The revision created by "apply & publish". */
  applied_revision: number | null;
}

/** An item of the list: file counts and whether the draft conflicts, instead of the files. */
export interface ProposalItem extends ProposalBase {
  files: { added: number; modified: number; deleted: number };
  conflicts: boolean;
}

export interface ProposalFile {
  path: string;
  change: FileChange;
  size: number | null;
}

export interface ProposalConflict {
  path: string;
  reason: ConflictReason | string;
}

export interface ProposalClosed {
  at: string;
  by: Person | null;
  agent: AgentRef | null;
  reason: string | null;
}

export interface Proposal extends ProposalBase {
  description: string;
  files: ProposalFile[];
  conflicts: ProposalConflict[];
  closed: ProposalClosed | null;
}

export interface ProposalFileContent {
  path: string;
  change: FileChange;
  text: string;
  layout: string;
  base_text: string;
  base_layout: string;
  diagnostics: Diagnostic[];
}

/** One entry of a `PUT`: new content of a path, or `revert` to drop the proposal's change of it. */
export interface FileEdit {
  path: string;
  text?: string;
  layout?: string;
  revert?: boolean;
}

const enc = encodeURIComponent;
const base = (id: string) => `/api/projects/${enc(id)}/proposals`;

export function listProposals(id: string, opts?: { status?: ProposalFilter; before?: number; limit?: number }) {
  const q = new URLSearchParams();
  if (opts?.status) q.set("status", opts.status);
  if (opts?.before !== undefined) q.set("before", String(opts.before));
  if (opts?.limit !== undefined) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return api<ProposalItem[]>("GET", `${base(id)}${qs ? `?${qs}` : ""}`);
}
export const getProposal = (id: string, n: number) => api<Proposal>("GET", `${base(id)}/${n}`);
export const getProposalFile = (id: string, n: number, path: string) =>
  api<ProposalFileContent>("GET", `${base(id)}/${n}/file?path=${enc(path)}`);
export const getProposalDiff = (id: string, n: number, against: "base" | "draft" = "base") =>
  api<{ files: DiffFile[] }>("GET", `${base(id)}/${n}/diff?against=${against}`);
export const updateProposal = (id: string, n: number, patch: { title?: string; description?: string; files?: FileEdit[] }) =>
  api<Proposal>("PUT", `${base(id)}/${n}`, patch);
export const applyProposal = (id: string, n: number, body: { mode: "publish" | "draft"; message?: string; overwrite?: boolean }) =>
  api<Proposal>("POST", `${base(id)}/${n}/apply`, body);
export const rejectProposal = (id: string, n: number, reason?: string) =>
  api<Proposal>("POST", `${base(id)}/${n}/reject`, reason ? { reason } : undefined);
export const withdrawProposal = (id: string, n: number) => api<Proposal>("POST", `${base(id)}/${n}/withdraw`);
