// The "New token" form of Settings -> API tokens: validation, the request it makes and the helpers of the list.

import type { ApiToken, CreateTokenRequest, Scope } from "../api/tokens";

export type Expiry = "never" | "7" | "30" | "90";
export const EXPIRIES: { value: Expiry; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];

export interface TokenForm {
  name: string;
  /** `write` includes `comment`, so the UI shows it as checked then. */
  comment: boolean;
  write: boolean;
  allProjects: boolean;
  projectIds: string[];
  expiry: Expiry;
}

export const emptyForm = (): TokenForm => ({ name: "", comment: false, write: false, allProjects: true, projectIds: [], expiry: "never" });

export const MAX_NAME = 100;

/** A message for the first problem of the form, or null when it can be submitted. */
export function validateTokenForm(f: TokenForm): string | null {
  const name = f.name.trim();
  if (name === "") return "Give the token a name, for example the agent that will use it";
  if ([...name].length > MAX_NAME) return `The name must be at most ${MAX_NAME} characters`;
  if (!f.allProjects && f.projectIds.length === 0) return "Select at least one project, or allow all projects";
  return null;
}

/** The scopes the form stands for, in the order read, comment, write (`read` is always there). */
export function formScopes(f: Pick<TokenForm, "comment" | "write">): Scope[] {
  const scopes: Scope[] = ["read"];
  if (f.comment || f.write) scopes.push("comment");
  if (f.write) scopes.push("write");
  return scopes;
}

/** The body of `POST /api/tokens`. */
export function tokenRequest(f: TokenForm): CreateTokenRequest {
  const body: CreateTokenRequest = { name: f.name.trim(), scopes: formScopes(f) };
  if (!f.allProjects) body.project_ids = f.projectIds;
  if (f.expiry !== "never") body.expires_in_days = Number(f.expiry);
  return body;
}

/** `sch_abcd1234…`: how a token is recognised in the list. */
export const maskedToken = (prefix: string): string => `sch_${prefix}…`;

export type TokenStatus = "active" | "revoked" | "expired";

export function tokenStatus(t: Pick<ApiToken, "revoked" | "expires_at">, now: number = Date.now()): TokenStatus {
  if (t.revoked) return "revoked";
  if (t.expires_at !== null && Date.parse(t.expires_at) <= now) return "expired";
  return "active";
}

/** What a token may do, in words: "read", "read, comment", "read, comment, write". */
export const scopesLabel = (scopes: Scope[]): string => scopes.join(", ");

export const projectsLabel = (t: Pick<ApiToken, "projects">): string =>
  t.projects === null ? "All projects" : t.projects.map((p) => p.name).join(", ") || "No projects";

/** The shell snippet shown next to a new token. */
export function tokenSnippet(token: string, origin: string): string {
  return `export SCHEMATIC_TOKEN=${token}\ncurl -H "Authorization: Bearer $SCHEMATIC_TOKEN" ${origin}/api/projects`;
}
