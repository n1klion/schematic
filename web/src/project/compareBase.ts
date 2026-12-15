// Loading the base side of a comparison and the per-path diff that goes with it.

import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { type DiffFile, getFile, getRevisionDiff, getRevisionFile, listFiles } from "../api/projects";
import { type Compare, parseSchema } from "../viewer/useViewer";
import type { BaseRef } from "./compare";

/** The text and layout of `path` in the base: null when the base has no such file. */
export async function loadBaseFile(projectId: string, base: BaseRef, path: string): Promise<{ text: string; layout: string } | null> {
  if (base === "draft") {
    const file = (await listFiles(projectId)).find((f) => f.path === path);
    return file ? getFile(projectId, file.id) : null;
  }
  try {
    return await getRevisionFile(projectId, base, path);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/** The base of a file for the canvas: parsed once (the worker parses it; the viewer then only classifies tables). A missing file makes every table new. */
export async function loadCompare(projectId: string, base: BaseRef, path: string): Promise<Compare> {
  const f = await loadBaseFile(projectId, base, path);
  return f ? { schema: await parseSchema(f.text), layout: f.layout } : { schema: null, layout: "" };
}

/** `GET .../revisions/{revision}/diff?against=`: what takes `against` to `revision`. Empty while `revision` is null (no comparison) or loading. */
export function useRevisionDiff(
  projectId: string,
  revision: number | null,
  against: BaseRef | null,
  /** Another value reloads the diff (e.g. after a save); the old diff stays shown meanwhile. */
  refreshKey: unknown = 0,
): { files: DiffFile[] | null; error: string | null } {
  const key = revision === null || against === null ? null : `${projectId}:${revision}:${against}`;
  const [state, setState] = useState<{ key: string | null; files: DiffFile[] | null; error: string | null }>({ key: null, files: null, error: null });
  useEffect(() => {
    if (key === null || revision === null || against === null) return;
    let cancelled = false;
    getRevisionDiff(projectId, revision, against).then(
      (d) => !cancelled && setState({ key, files: d.files, error: null }),
      (e: unknown) => !cancelled && setState({ key, files: null, error: e instanceof Error ? e.message : "Something went wrong" }),
    );
    return () => {
      cancelled = true;
    };
  }, [key, projectId, revision, against, refreshKey]);
  return state.key === key ? state : { files: null, error: null };
}
