/** Error of an API call: the HTTP status plus the `{"error": {code, message}}` the server sent. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Calls the JSON API. Resolves to the parsed body (`undefined` for 204); rejects with `ApiError` on non-2xx. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
    const code = typeof e?.code === "string" ? e.code : "unknown";
    const message = typeof e?.message === "string" ? e.message : res.statusText || `HTTP ${res.status}`;
    throw new ApiError(res.status, code, message);
  }
  return data as T;
}
