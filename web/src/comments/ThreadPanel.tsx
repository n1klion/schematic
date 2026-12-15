import { useCallback, useEffect, useState } from "react";
import { AuthorName } from "../ui/AuthorName";
import {
  type Comment,
  type Thread,
  addReply,
  createThread,
  deleteComment,
  editComment,
  listThreads,
  reopenThread,
  resolveThread,
} from "../api/comments";
import { relativeTime } from "../project/time";
import { ConfirmModal } from "../ui/Modal";
import { CommentBox } from "./CommentBox";
import {
  type AnchorRef,
  type Who,
  anchorLabel,
  canComment,
  canDeleteComment,
  canEditComment,
  canResolve,
  openFirst,
  orphanReason,
  threadsOfAnchor,
} from "./threads";

interface Props {
  projectId: string;
  anchor: AnchorRef;
  /** Start with the "new thread" box open. */
  compose: boolean;
  who: Who;
  /** Changes when the comments should be refetched. */
  refreshKey: number;
  /** An own mutation happened: refresh everything. */
  onMutated: () => void;
  /** "Show on canvas"; undefined: not possible now (another file, or the table is not in this diagram). */
  onShow?: () => void;
  /** The "← list" button; undefined: no list to go back to. */
  onBack?: () => void;
  onClose: () => void;
  onSignIn: () => void;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

/** The threads of one anchor in the inspector column: read them, reply, resolve, edit and delete; start a new thread. */
export function ThreadPanel({ projectId, anchor, compose, who, refreshKey, onMutated, onShow, onBack, onClose, onSignIn }: Props) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [composing, setComposing] = useState(compose);
  const [showResolved, setShowResolved] = useState(false);
  const [deleting, setDeleting] = useState<{ thread: Thread; comment: Comment } | null>(null);

  const { fileId, filePath, table, column } = anchor;
  useEffect(() => {
    let cancelled = false;
    // A deleted file has no id: its threads come from the project-wide list of orphans.
    const load = fileId !== null ? listThreads(projectId, { file_id: fileId, status: "all" }) : listThreads(projectId, { status: "all", anchor_status: "missing_file" });
    load.then(
      (all) => {
        if (cancelled) return;
        setThreads(threadsOfAnchor(all, { fileId, filePath, table, column, status: "ok" }));
        setError(null);
      },
      (e: unknown) => !cancelled && setError(errorMessage(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, fileId, filePath, table, column, refreshKey]);

  const act = useCallback(
    async (fn: () => Promise<unknown>) => {
      setError(null);
      try {
        await fn();
        onMutated();
      } catch (e) {
        setError(errorMessage(e));
        onMutated(); // the thread may have changed under us
      }
    },
    [onMutated],
  );

  const status = threads?.[0]?.anchor_status ?? anchor.status;
  const notice = orphanReason(status, column);
  const mayWrite = canComment(who) && fileId !== null && status === "ok";
  const { open, resolved } = openFirst(threads ?? []);
  const composeOpen = mayWrite && (composing || (threads !== null && threads.length === 0));

  return (
    <div className="inspector-body comments-panel">
      <div className="panel-head">
        {onBack && (
          <button className="icon" title="Back to all comments" aria-label="Back to all comments" onClick={onBack}>
            ←
          </button>
        )}
        <h2 className="ellipsis" title={anchorLabel({ table, column })}>
          {anchorLabel({ table, column })}
        </h2>
        <span className="grow" />
        <button className="icon" title="Close" aria-label="Close comments" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="muted ellipsis" title={filePath}>
        {filePath}
      </div>
      {onShow && (
        <button className="small show-on-canvas" onClick={onShow}>
          Show on canvas
        </button>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}.
        </div>
      )}
      {error && (
        <div className="error list-note" role="alert">
          {error}
        </div>
      )}

      {!canComment(who) && (
        <div className="muted comment-hint">
          {who.userId === null ? (
            <>
              <button className="link" onClick={onSignIn}>
                Sign in to comment
              </button>
            </>
          ) : (
            "You can read comments but not write them."
          )}
        </div>
      )}

      {mayWrite && !composeOpen && (
        <button className="small" onClick={() => setComposing(true)}>
          New thread
        </button>
      )}
      {composeOpen && (
        <div className="thread new-thread">
          <CommentBox
            autoFocus
            placeholder={column === null ? `Comment on ${table}` : `Comment on ${table}.${column}`}
            submitLabel="Comment"
            onCancel={threads && threads.length > 0 ? () => setComposing(false) : onBack ? onBack : onClose}
            onSubmit={async (body) => {
              await createThread(projectId, { file_id: fileId!, table, column, body });
              setComposing(false);
              onMutated();
            }}
          />
        </div>
      )}

      {threads === null && !error && <div className="list-note">Loading…</div>}
      {threads?.length === 0 && !mayWrite && <div className="list-note">No comments here yet.</div>}
      {open.map((t) => (
        <ThreadView key={t.id} thread={t} projectId={projectId} who={who} act={act} onDelete={(c) => setDeleting({ thread: t, comment: c })} />
      ))}
      {resolved.length > 0 && (
        <>
          <button className="link muted resolved-toggle" aria-expanded={showResolved} onClick={() => setShowResolved((s) => !s)}>
            {showResolved ? "▾" : "▸"} Resolved ({resolved.length})
          </button>
          {showResolved &&
            resolved.map((t) => (
              <ThreadView key={t.id} thread={t} projectId={projectId} who={who} act={act} onDelete={(c) => setDeleting({ thread: t, comment: c })} />
            ))}
        </>
      )}

      {deleting && (
        <ConfirmModal
          title="Delete comment"
          message="Delete this comment? This cannot be undone."
          confirmLabel="Delete"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await deleteComment(projectId, deleting.thread.id, deleting.comment.id);
            onMutated();
          }}
        />
      )}
    </div>
  );
}

interface ThreadViewProps {
  thread: Thread;
  projectId: string;
  who: Who;
  act: (fn: () => Promise<unknown>) => Promise<void>;
  onDelete: (c: Comment) => void;
}

function ThreadView({ thread, projectId, who, act, onDelete }: ThreadViewProps) {
  const isResolved = thread.resolved_at !== null;
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section className={`thread${isResolved ? " resolved" : ""}`}>
      <div className="thread-head">
        <span className="muted">
          {isResolved ? `Resolved${thread.resolved_by ? ` by ${thread.resolved_by.name}` : ""} ${relativeTime(thread.resolved_at!)}` : "Open"}
        </span>
        {canResolve(who, thread) && (
          <button className="small" onClick={() => void act(() => (isResolved ? reopenThread(projectId, thread.id) : resolveThread(projectId, thread.id)))}>
            {isResolved ? "Reopen" : "Resolve"}
          </button>
        )}
      </div>
      <ul className="plain comments">
        {thread.comments.map((c) => (
          <li key={c.id} className="comment">
            <div className="comment-meta">
              <AuthorName person={c.author?.name} agent={c.agent} fallback="deleted user" />
              <span className="muted" title={c.created_at}>
                {relativeTime(c.created_at)}
              </span>
              {c.edited_at && !c.deleted && (
                <span className="muted" title={`Edited ${c.edited_at}`}>
                  (edited)
                </span>
              )}
            </div>
            {c.deleted ? (
              <div className="muted">Comment deleted.</div>
            ) : editing === c.id ? (
              <CommentBox
                autoFocus
                initial={c.body ?? ""}
                placeholder="Edit comment"
                submitLabel="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (body) => {
                  await editComment(projectId, thread.id, c.id, body);
                  setEditing(null);
                  await act(async () => {});
                }}
              />
            ) : (
              <div className="comment-body">{c.body}</div>
            )}
            {!c.deleted && editing !== c.id && (canEditComment(who, c) || canDeleteComment(who, c)) && (
              <div className="comment-actions">
                {canEditComment(who, c) && (
                  <button className="link muted" onClick={() => setEditing(c.id)}>
                    Edit
                  </button>
                )}
                {canDeleteComment(who, c) && (
                  <button className="link muted" onClick={() => onDelete(c)}>
                    Delete
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {canComment(who) && (
        <CommentBox
          placeholder="Reply…"
          submitLabel="Reply"
          onSubmit={async (body) => {
            await addReply(projectId, thread.id, body);
            await act(async () => {});
          }}
        />
      )}
    </section>
  );
}
