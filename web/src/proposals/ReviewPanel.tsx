import { useEffect, useState } from "react";
import type { MouseEvent } from "react";
import { authorLabel } from "../api/agent";
import type { DiffFile } from "../api/projects";
import { type Proposal, getProposalDiff } from "../api/proposals";
import { DiffView } from "../project/DiffView";
import { relativeTime } from "../project/time";
import { Link, proposalPath, revisionPath } from "../router";
import { AuthorName } from "../ui/AuthorName";
import { useAction } from "../ui/Modal";
import { CHANGE_MARK, STATUS_LABEL, conflictText } from "./format";
import { TextDiff } from "./TextDiff";

interface Props {
  projectId: string;
  proposal: Proposal;
  /** The open file's path and its texts (the saved version of the proposal and the base's). */
  path: string | null;
  texts: { base: string; next: string } | null;
  canModify: boolean;
  /** Saves the title and description. */
  onSaveDetails: (patch: { title: string; description: string }) => Promise<void>;
  /** A link to another file was clicked; the page may stop it (unsaved edits). */
  onLeave: (e: MouseEvent<HTMLAnchorElement>) => void;
}

type View = "schema" | "text";

/** The right column of a review: what the proposal is, why it conflicts, how it ended, and its changes. */
export function ReviewPanel({ projectId, proposal: p, path, texts, canModify, onSaveDetails, onLeave }: Props) {
  const [view, setView] = useState<View>("schema");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(p.title);
  const [description, setDescription] = useState(p.description);
  const { busy, error, setError, run } = useAction();

  const startEdit = () => {
    setTitle(p.title);
    setDescription(p.description);
    setError(null);
    setEditing(true);
  };
  const titleOk = title.trim() !== "" && title.trim().length <= 200;

  return (
    <div className="inspector-body history review-panel">
      <div className="review-title">
        <h2>
          <span className="muted">#{p.number}</span> {p.title}
        </h2>
        <span className={`badge proposal-status ${p.status}`}>{STATUS_LABEL[p.status]}</span>
      </div>
      <div className="muted rev-meta">
        <AuthorName person={p.author?.name} agent={p.agent} /> · {relativeTime(p.created_at)} ·{" "}
        {p.base_revision === null ? (
          "based on the empty project"
        ) : (
          <>
            based on <Link to={revisionPath(projectId, p.base_revision)}>revision {p.base_revision}</Link>
          </>
        )}
      </div>

      {editing ? (
        <form
          className="review-edit"
          onSubmit={(e) => {
            e.preventDefault();
            if (!titleOk) return;
            void run(async () => {
              await onSaveDetails({ title: title.trim(), description });
              setEditing(false);
            });
          }}
        >
          <label>
            Title
            <input type="text" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            Description
            <textarea rows={6} maxLength={20000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <div className="review-edit-actions">
            <button type="submit" className="small primary" disabled={busy || !titleOk}>
              Save
            </button>
            <button type="button" className="small" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          {p.description.trim() !== "" && <div className="review-description">{p.description}</div>}
          {canModify && (
            <button className="link muted" onClick={startEdit}>
              Edit title and description
            </button>
          )}
        </>
      )}

      {p.closed && (
        <div className={`review-closed ${p.status}`} role="status">
          <strong>
            {STATUS_LABEL[p.status]} {relativeTime(p.closed.at)}
          </strong>
          {p.closed.by && p.status !== "withdrawn" && (
            <>
              {" "}
              by {authorLabel(p.closed.by.name, p.closed.agent)}
            </>
          )}
          {p.applied_revision !== null && (
            <div>
              Published as <Link to={revisionPath(projectId, p.applied_revision)}>revision {p.applied_revision}</Link>
            </div>
          )}
          {p.status === "applied" && p.applied_revision === null && <div>Applied to the draft.</div>}
          {p.closed.reason && <div className="review-reason">{p.closed.reason}</div>}
        </div>
      )}

      {p.conflicts.length > 0 && (
        <div className="conflicts" role="alert">
          <strong>Conflicts with the draft</strong>
          <ul className="plain">
            {p.conflicts.map((c) => (
              <li key={c.path}>
                <Link to={proposalPath(projectId, p.number, c.path)} className="mono" onClick={onLeave}>
                  {c.path}
                </Link>{" "}
                <span className="muted">{conflictText(c.reason)}</span>
              </li>
            ))}
          </ul>
          <div className="muted">Applying needs an overwrite of these files.</div>
        </div>
      )}

      {path !== null && (
        <>
          <div className="segmented-tabs review-tabs" role="tablist">
            <button role="tab" aria-selected={view === "schema"} className={view === "schema" ? "active" : ""} onClick={() => setView("schema")}>
              Schema changes
            </button>
            <button role="tab" aria-selected={view === "text"} className={view === "text" ? "active" : ""} onClick={() => setView("text")}>
              Text diff
            </button>
          </div>
          <div className="diff-path ellipsis" title={path}>
            {CHANGE_MARK[p.files.find((f) => f.path === path)?.change ?? "modified"]} {path}
          </div>
          {view === "schema" ? (
            <SchemaChanges projectId={projectId} number={p.number} stamp={p.updated_at} path={path} />
          ) : texts ? (
            <TextDiff oldText={texts.base} newText={texts.next} />
          ) : (
            <div className="list-note">Loading…</div>
          )}
        </>
      )}
    </div>
  );
}

/** The semantic diff of the proposal against its base, for one file (reloaded when the proposal changes). */
function SchemaChanges({ projectId, number, stamp, path }: { projectId: string; number: number; stamp: string; path: string }) {
  const [state, setState] = useState<{ files: DiffFile[] } | { error: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    getProposalDiff(projectId, number, "base").then(
      (d) => !cancelled && setState(d),
      (e: unknown) => !cancelled && setState({ error: e instanceof Error ? e.message : "Something went wrong" }),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, number, stamp]);
  if (!state) return <div className="list-note">Loading…</div>;
  if ("error" in state) return <div className="error list-note">{state.error}</div>;
  return <DiffView files={state.files.filter((f) => f.path === path)} />;
}
