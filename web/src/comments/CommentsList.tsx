import { useEffect, useState } from "react";
import { type Thread, listThreads } from "../api/comments";
import { relativeTime } from "../project/time";
import {
  type ListFilter,
  orphanReason,
  type Tab,
  anchorLabel,
  excerpt,
  filterThreads,
  groupThreads,
  orphanBadge,
  replyCount,
} from "./threads";

interface Props {
  projectId: string;
  refreshKey: number;
  /** The open file, to mark its group. */
  currentFileId: string | null;
  onOpen: (thread: Thread) => void;
  onClose: () => void;
}

const TABS: { tab: Tab; label: string }[] = [
  { tab: "open", label: "Open" },
  { tab: "resolved", label: "Resolved" },
  { tab: "all", label: "All" },
];

/** Every thread of the project, grouped by file and anchor, with Open / Resolved / All tabs and an orphan filter. */
export function CommentsList({ projectId, refreshKey, currentFileId, onOpen, onClose }: Props) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ListFilter>({ tab: "open", orphanedOnly: false });

  useEffect(() => {
    let cancelled = false;
    listThreads(projectId, { status: "all" }).then(
      (all) => {
        if (cancelled) return;
        setThreads(all);
        setError(null);
      },
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Something went wrong"),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, refreshKey]);

  const shown = threads ? groupThreads(filterThreads(threads, filter)) : [];
  const count = (tab: Tab) => (threads ? filterThreads(threads, { ...filter, tab }).length : 0);
  const orphans = threads?.filter((t) => t.anchor_status !== "ok").length ?? 0;

  return (
    <div className="inspector-body comments-panel">
      <div className="panel-head">
        <h2>Comments</h2>
        <span className="grow" />
        <button className="icon" title="Close comments" aria-label="Close comments" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="segmented tabs" role="tablist">
        {TABS.map(({ tab, label }) => (
          <button key={tab} role="tab" aria-selected={filter.tab === tab} className={filter.tab === tab ? "active" : ""} onClick={() => setFilter({ ...filter, tab })}>
            {label} {threads && <span className="muted">{count(tab)}</span>}
          </button>
        ))}
      </div>
      <label className="check">
        <input type="checkbox" checked={filter.orphanedOnly} onChange={(e) => setFilter({ ...filter, orphanedOnly: e.target.checked })} />
        Orphaned only {threads && <span className="muted">({orphans})</span>}
      </label>
      {error && (
        <div className="error list-note" role="alert">
          {error}
        </div>
      )}
      {threads === null && !error && <div className="list-note">Loading…</div>}
      {threads && shown.length === 0 && <div className="list-note">{threads.length === 0 ? "No comments yet." : "Nothing matches the filter."}</div>}
      {shown.map((f) => (
        <section key={f.fileId ?? `path:${f.path}`} className="comment-file">
          <h3 className="ellipsis" title={f.path}>
            {f.path}
            {f.fileId === null && <span className="muted"> (deleted)</span>}
            {f.fileId !== null && f.fileId === currentFileId && <span className="muted"> (open)</span>}
          </h3>
          {f.anchors.map((a) => (
            <div key={anchorLabel(a.anchor)} className="comment-anchor">
              <div className="anchor-line">
                <span className="mono ellipsis" title={anchorLabel(a.anchor)}>
                  {anchorLabel(a.anchor)}
                </span>
                {orphanBadge(a.status) && <span className="badge orphan" title={orphanReason(a.status, a.anchor.column) ?? undefined}>
                    {orphanBadge(a.status)}
                  </span>}
              </div>
              <ul className="plain">
                {a.threads.map((t) => (
                  <li key={t.id}>
                    <button className={`thread-item${t.resolved_at ? " resolved" : ""}`} onClick={() => onOpen(t)}>
                      <span className="excerpt">{excerpt(t) || "(deleted)"}</span>
                      <span className="muted thread-meta">
                        {t.resolved_at && "resolved · "}
                        {replyCount(t)} {replyCount(t) === 1 ? "reply" : "replies"} · {relativeTime(t.last_activity_at)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
