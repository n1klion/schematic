// SQL DDL and Mongoose exports: from the server for a project file, from the WASM core for a text, plus saving files.

import { ApiError } from "../api/client";
import { getShareToken } from "../api/shareToken";
import type { Diagnostic, Schema } from "../model";
import type { TextFormat } from "./options";

export interface TextExport {
  text: string;
  /** Diagnostics of the exported file: errors leave things out of the output, warnings do not. */
  errors: number;
  warnings: number;
}

/** Which exports have something to export: SQL needs a PostgreSQL or ClickHouse database, Mongoose a MongoDB one. */
export function engineSupport(schema: Schema | null): Record<TextFormat, boolean> {
  const engines = new Set(schema?.databases.map((d) => d.engine));
  return { sql: engines.has("postgres") || engines.has("clickhouse"), mongoose: engines.has("mongodb") };
}

export interface ServerTarget {
  /** The file's path in the project. */
  path: string;
  /** A published revision; null: the draft. */
  revision: number | null;
}

/** The export endpoint's URL (see docs/api.md). */
export function serverExportUrl(projectId: string, format: TextFormat, t: ServerTarget): string {
  const q = new URLSearchParams({ format, path: t.path });
  if (t.revision !== null) q.set("revision", String(t.revision));
  return `/api/projects/${encodeURIComponent(projectId)}/export?${q}`;
}

const count = (h: Headers, name: string) => Number.parseInt(h.get(name) ?? "0", 10) || 0;

/** `GET /api/projects/{id}/export`: the generated code and the diagnostic counts of the response headers. */
export async function fetchServerExport(projectId: string, format: TextFormat, t: ServerTarget): Promise<TextExport> {
  const token = getShareToken(projectId);
  const res = await fetch(serverExportUrl(projectId, format, t), { credentials: "same-origin", headers: token ? { "X-Share-Token": token } : undefined });
  const body = await res.text();
  if (!res.ok) {
    let code = "unknown";
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const e = (JSON.parse(body) as { error?: { code?: unknown; message?: unknown } }).error;
      if (typeof e?.code === "string") code = e.code;
      if (typeof e?.message === "string") message = e.message;
    } catch {
      // not JSON: keep the status text
    }
    throw new ApiError(res.status, code, message);
  }
  return { text: body, errors: count(res.headers, "X-Schematic-Errors"), warnings: count(res.headers, "X-Schematic-Warnings") };
}

/** A result of the WASM export (`exportText` of the worker) as a `TextExport`; throws when the export could not run. */
export function fromWasm(r: { output: string | null; diagnostics: Diagnostic[]; error: string | null }): TextExport {
  if (r.output === null) throw new Error(r.error ?? "The export failed.");
  return {
    text: r.output,
    errors: r.diagnostics.filter((d) => d.severity === "error").length,
    warnings: r.diagnostics.filter((d) => d.severity === "warning").length,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What to tell the user about an export that came with diagnostics; null when it was clean. */
export function diagnosticsNotice(r: TextExport): { title: string; description: string } | null {
  if (r.errors === 0 && r.warnings === 0) return null;
  const parts = [r.errors > 0 ? plural(r.errors, "error") : "", r.warnings > 0 ? plural(r.warnings, "warning") : ""].filter(Boolean);
  return {
    title: `Exported with ${parts.join(" and ")} in the schema`,
    description: r.errors > 0 ? "What could not be read is left out of the output; its header says so. Fix the errors in the editor and export again." : "The output is complete; the warnings are shown in the diagnostics list.",
  };
}

/** Saves `blob` as a file through a temporary link. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  // The download starts in this task; the URL can go a little later.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
