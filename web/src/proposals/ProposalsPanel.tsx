import { useCallback, useEffect, useRef, useState } from "react";
import { type ProposalFilter, type ProposalItem, listProposals } from "../api/proposals";
import { Link, proposalPath } from "../router";
import { AuthorName } from "../ui/AuthorName";
import { relativeTime } from "../project/time";
import { STATUS_LABEL, filesSummary } from "./format";

const PAGE = 30;

interface Props {
  projectId: string;
  /** Changes when proposals changed (a socket event), so the list reloads. */
  refreshKey: number;
  onClose: () => void;
}

/** The proposals of a project (Open / Closed, newest first, "Load more"), shown in the right column. */
export function ProposalsPanel({ projectId, refreshKey, onClose }: Props) {
  const [filter, setFilter] = useState<Exclude<ProposalFilter, "all">>("open");
  const [items, setItems] = useState<ProposalItem[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const seq = useRef(0);
  const load = useCallback(
    async (before?: number) => {
      const mine = ++seq.current;
      setLoading(true);
      setError(null);
      try {
        const page = await listProposals(projectId, { status: filter, before, limit: PAGE });
        if (mine !== seq.current) return; // another filter or a newer load took over
        setItems((old) => (before === undefined ? page : [...(old ?? []), ...page]));
        setMore(page.length === PAGE);
      } catch (e) {
        if (mine === seq.current) setError(e instanceof Error ? e.message : "Something went wrong");
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [projectId, filter],
  );

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <div className="inspector-body history proposals">
      <div className="history-head">
        <h2>Proposals</h2>
        <button className="icon" title="Close proposals" aria-label="Close proposals" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="segmented-tabs" role="tablist">
        {(["open", "closed"] as const).map((f) => (
          <button
            key={f}
            role="tab"
            aria-selected={filter === f}
            className={filter === f ? "active" : ""}
            onClick={() => {
              setItems(null);
              setFilter(f);
            }}
          >
            {f === "open" ? "Open" : "Closed"}
          </button>
        ))}
      </div>
      {error && (
        <div className="error list-note" role="alert">
          {error}
        </div>
      )}
      {items?.length === 0 && <div className="list-note">{filter === "open" ? "No open proposals." : "No closed proposals."}</div>}
      <ul className="plain revisions">
        {items?.map((p) => (
          <li key={p.number}>
            <Link to={proposalPath(projectId, p.number)} className="rev-link" title="Review this proposal">
              <span className="rev-top">
                <strong>
                  #{p.number} {p.title}
                </strong>
                <span className="rev-summary">{filesSummary(p.files)}</span>
              </span>
              <span className="muted rev-meta">
                <AuthorName person={p.author?.name} agent={p.agent} /> · {relativeTime(p.created_at)}
                {p.status !== "open" && <span className={`badge proposal-status ${p.status}`}>{STATUS_LABEL[p.status]}</span>}
                {p.conflicts && (
                  <span className="badge proposal-conflict" title="The draft changed after the base revision of this proposal">
                    conflicts
                  </span>
                )}
              </span>
            </Link>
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
