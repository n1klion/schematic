import { useEffect, useState } from "react";
import { type DiffFile, getRevisionDiff } from "../api/projects";
import { groupDiff } from "./revisions";

/** The change lines of a diff, grouped by file status and colored by change kind. */
export function DiffView({ files }: { files: DiffFile[] }) {
  const groups = groupDiff(files);
  if (groups.length === 0) return <div className="list-note">No changes</div>;
  return (
    <div className="diff">
      {groups.map((g) => (
        <section key={g.status}>
          <h4>{g.label}</h4>
          {g.files.map((f) => (
            <div key={f.path} className="diff-file">
              <div className="diff-path ellipsis" title={f.path}>
                {f.path}
              </div>
              {f.lines.length === 0 ? (
                <div className="muted">no schema changes</div>
              ) : (
                <ul className="plain">
                  {f.lines.map((l, i) => (
                    <li key={i} className={`chg chg-${l.kind}`}>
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
  if (!state) return <div className="list-note">Loading…</div>;
  if ("error" in state) return <div className="error list-note">{state.error}</div>;
  return <DiffView files={state.files} />;
}
