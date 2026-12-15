import { getShareToken, projectIdOf } from "./shareToken";

/** Error of an API call: the HTTP status plus the `{"error": {code, message}}` the server sent. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** For a stale `base_version` (409): the file's current version. */
    readonly currentVersion?: number,
    /** For applying a proposal over draft changes (409): the files that conflict. */
    readonly conflicts?: { path: string; reason: string }[],
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiOptions {
  /** Let the request outlive the page (used on `pagehide`; the body must stay small). */
  keepalive?: boolean;
}

/**
 * Calls the JSON API. Resolves to the parsed body (`undefined` for 204); rejects with `ApiError` on non-2xx.
 * Calls under `/api/projects/:id` carry the share token remembered for that project, if any.
 */
export async function api<T>(method: string, path: string, body?: unknown, opts?: ApiOptions): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const projectId = projectIdOf(path);
  const token = projectId ? getShareToken(projectId) : null;
  if (token) headers["X-Share-Token"] = token;
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
    ...(opts?.keepalive ? { keepalive: true } : {}),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: unknown; message?: unknown; current_version?: unknown; conflicts?: unknown } } | undefined)?.error;
    const code = typeof e?.code === "string" ? e.code : "unknown";
    const message = typeof e?.message === "string" ? e.message : res.statusText || `HTTP ${res.status}`;
    const current = typeof e?.current_version === "number" ? e.current_version : undefined;
    const conflicts = Array.isArray(e?.conflicts)
      ? (e.conflicts as { path?: unknown; reason?: unknown }[]).flatMap((c) =>
          typeof c.path === "string" ? [{ path: c.path, reason: typeof c.reason === "string" ? c.reason : "" }] : [],
        )
      : undefined;
    throw new ApiError(res.status, code, message, current, conflicts);
  }
  return data as T;
}
