import { useEffect, useState } from "react";
import { type DiffFile, getRevisionDiff } from "../api/projects";
import { Note } from "./Panel";
import { groupDiff } from "./revisions";

/** The colour of a change by kind (light and dark). */
export const ADDED_TEXT = "text-green-700 dark:text-green-400";
export const REMOVED_TEXT = "text-red-600 dark:text-red-400";
export const CHANGED_TEXT = "text-amber-700 dark:text-amber-400";
export const RENAMED_TEXT = "text-blue-600 dark:text-blue-400";

const CHG_CLASS: Record<string, string> = { added: ADDED_TEXT, removed: REMOVED_TEXT, changed: CHANGED_TEXT, renamed: RENAMED_TEXT };

/** The change lines of a diff, grouped by file status and colored by change kind. */
export function DiffView({ files }: { files: DiffFile[] }) {
  const groups = groupDiff(files);
  if (groups.length === 0) return <Note>No changes</Note>;
  return (
    <div className="flex flex-col gap-1">
      {groups.map((g) => (
        <section key={g.status}>
          <h4 className="mt-2 mb-0.5 text-xs font-medium text-muted-foreground uppercase">{g.label}</h4>
          {g.files.map((f) => (
            <div key={f.path} className="mt-1">
              <div className="truncate text-xs font-semibold" title={f.path}>
                {f.path}
              </div>
              {f.lines.length === 0 ? (
                <div className="text-sm text-muted-foreground">no schema changes</div>
              ) : (
                <ul className="m-0 list-none p-0">
                  {f.lines.map((l, i) => (
                    <li key={i} className={`font-mono text-xs [overflow-wrap:anywhere] ${CHG_CLASS[l.kind] ?? ""}`}>
                      {l.text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/** Loads and shows `GET .../revisions/{n}/diff?against=...`. */
export function RevisionDiff({ projectId, number, against }: { projectId: string; number: number; against: number | "draft" | "previous" }) {
  const [state, setState] = useState<{ files: DiffFile[] } | { error: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    setState(null);
    getRevisionDiff(projectId, number, against).then(
      (d) => !cancelled && setState(d),
      (e: unknown) => !cancelled && setState({ error: e instanceof Error ? e.message : "Something went wrong" }),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, number, against]);
  if (!state) return <Note>Loading…</Note>;
  if ("error" in state) return <Note error>{state.error}</Note>;
  return <DiffView files={state.files} />;
}
