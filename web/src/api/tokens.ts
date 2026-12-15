// Typed calls of the API tokens API (docs/api.md, "API tokens").

import { api } from "./client";

export type Scope = "read" | "comment" | "write";

export interface ApiToken {
  id: string;
  name: string;
  /** The first 8 characters after `sch_`, to recognise the token. */
  prefix: string;
  scopes: Scope[];
  /** The projects the token is limited to; null: all projects of the user. */
  projects: { id: string; name: string }[] | null;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked: boolean;
}

/** The answer of creating a token: the secret `token` is only ever returned here. */
export interface CreatedToken extends ApiToken {
  token: string;
}

export interface CreateTokenRequest {
  name: string;
  scopes: Scope[];
  project_ids?: string[];
  expires_in_days?: number;
}

export const listTokens = () => api<ApiToken[]>("GET", "/api/tokens");
export const createToken = (body: CreateTokenRequest) => api<CreatedToken>("POST", "/api/tokens", body);
export const revokeToken = (id: string) => api<void>("DELETE", `/api/tokens/${encodeURIComponent(id)}`);
