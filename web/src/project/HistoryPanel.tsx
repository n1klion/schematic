import { useCallback, useEffect, useState } from "react";
import { type Revision, listRevisions } from "../api/projects";
import { Link, proposalPath, revisionPath } from "../router";
import { RevisionDiff } from "./DiffView";
import { formatSummary } from "./revisions";
import { relativeTime } from "./time";
import { AuthorName } from "../ui/AuthorName";

const PAGE = 30;

interface Props {
  projectId: string;
  /** Changes when something was published, so the list reloads. */
  refreshKey: number;
  /** The revision shown on the canvas, if any. */
  active: number | null;
  /** Show what restoring this revision would change in the draft. */
  compareWithDraft: number | null;
  onCloseCompare: () => void;
  onClose: () => void;
}

/** The revision list (newest first, "Load more"), shown in the inspector column. */
export function HistoryPanel({ projectId, refreshKey, active, compareWithDraft, onCloseCompare, onClose }: Props) {
  const [items, setItems] = useState<Revision[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const load = useCallback(
    async (before?: number) => {
      setLoading(true);
      setError(null);
      try {
        const page = await listRevisions(projectId, { before, limit: PAGE });
        setItems((old) => (before === undefined ? page : [...(old ?? []), ...page]));
        setMore(page.length === PAGE);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Something went wrong");
      } finally {
        setLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const toggle = (n: number) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(n)) next.add(n);
      return next;
    });

  return (
    <div className="inspector-body history">
      <div className="history-head">
        <h2>History</h2>
        <button className="icon" title="Close history" aria-label="Close history" onClick={onClose}>
          ✕
        </button>
      </div>
      {compareWithDraft !== null && (
        <div className="history-compare">
          <div className="history-compare-head">
            <strong>Revision {compareWithDraft} vs draft</strong>
            <button className="small" onClick={onCloseCompare}>
              Close
            </button>
          </div>
          <div className="muted">Restoring this revision would change the draft like this:</div>
          <RevisionDiff projectId={projectId} number={compareWithDraft} against="draft" />
        </div>
      )}
      {error && (
        <div className="error list-note" role="alert">
          {error}
        </div>
      )}
      {items?.length === 0 && <div className="list-note">Nothing published yet.</div>}
      <ul className="plain revisions">
        {items?.map((r) => (
          <li key={r.number} className={r.number === active ? "active" : ""}>
            <Link to={revisionPath(projectId, r.number)} className="rev-link" title="Open this revision">
              <span className="rev-top">
                <strong>#{r.number}</strong>
                <span className="rev-summary">{formatSummary(r.summary)}</span>
              </span>
              <span className="rev-message">{r.message}</span>
              <span className="muted rev-meta">
                <AuthorName person={r.created_by?.name} agent={r.agent} /> · {relativeTime(r.created_at)}
              </span>
            </Link>
            {r.proposal && (
              <Link to={proposalPath(projectId, r.proposal.number)} className="rev-proposal muted" title={r.proposal.title}>
                from proposal #{r.proposal.number}
              </Link>
            )}
            <button className="link muted" aria-expanded={expanded.has(r.number)} onClick={() => toggle(r.number)}>
              {expanded.has(r.number) ? "Hide changes" : "Changes"}
            </button>
            {expanded.has(r.number) && <RevisionDiff projectId={projectId} number={r.number} against="previous" />}
          </li>
        ))}
      </ul>
      {items === null && loading && <div className="list-note">Loading…</div>}
      {more && (
        <button className="small load-more" disabled={loading} onClick={() => void load(items?.[items.length - 1]?.number)}>
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}
