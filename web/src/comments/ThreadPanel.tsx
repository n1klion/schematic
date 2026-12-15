import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { Note, Panel, PanelClose, PanelTitle } from "../project/Panel";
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
    <Panel
      header={
        <>
          {onBack && (
            <Button variant="ghost" size="icon-sm" title="Back to all comments" aria-label="Back to all comments" onClick={onBack}>
              <ArrowLeft />
            </Button>
          )}
          <PanelTitle title={anchorLabel({ table, column })}>{anchorLabel({ table, column })}</PanelTitle>
          <PanelClose label="Close comments" title="Close" onClick={onClose} />
        </>
      }
    >
      <div className="truncate text-sm text-muted-foreground" title={filePath}>
        {filePath}
      </div>
      {onShow && (
        <Button variant="outline" size="sm" className="self-start" onClick={onShow}>
          Show on canvas
        </Button>
      )}
      {notice && (
        <div className="rounded-md border border-l-4 border-warning bg-warning/10 px-2.5 py-1.5 text-sm" role="status">
          {notice}.
        </div>
      )}
      {error && (
        <Note error role="alert">
          {error}
        </Note>
      )}

      {!canComment(who) && (
        <div className="text-xs text-muted-foreground">
          {who.userId === null ? (
            <Button variant="link" size="xs" className="h-auto p-0" onClick={onSignIn}>
              Sign in to comment
            </Button>
          ) : (
            "You can read comments but not write them."
          )}
        </div>
      )}

      {mayWrite && !composeOpen && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => setComposing(true)}>
          New thread
        </Button>
      )}
      {composeOpen && (
        <div className="flex flex-col gap-2 rounded-md border border-border p-2">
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

      {threads === null && !error && <Note>Loading…</Note>}
      {threads?.length === 0 && !mayWrite && <Note>No comments here yet.</Note>}
      {open.map((t) => (
        <ThreadView key={t.id} thread={t} projectId={projectId} who={who} act={act} onDelete={(c) => setDeleting({ thread: t, comment: c })} />
      ))}
      {resolved.length > 0 && (
        <>
          <Button variant="ghost" size="xs" className="self-start text-muted-foreground" aria-expanded={showResolved} onClick={() => setShowResolved((s) => !s)}>
            {showResolved ? <ChevronDown /> : <ChevronRight />} Resolved ({resolved.length})
          </Button>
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
    </Panel>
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
    <section className={cn("flex flex-col gap-2 rounded-md border border-border p-2", isResolved && "opacity-80")}>
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-sm text-muted-foreground">
          {isResolved ? `Resolved${thread.resolved_by ? ` by ${thread.resolved_by.name}` : ""} ${relativeTime(thread.resolved_at!)}` : "Open"}
        </span>
        {canResolve(who, thread) && (
          <Button variant="outline" size="xs" onClick={() => void act(() => (isResolved ? reopenThread(projectId, thread.id) : resolveThread(projectId, thread.id)))}>
            {isResolved ? "Reopen" : "Resolve"}
          </Button>
        )}
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {thread.comments.map((c) => (
          <li key={c.id} className="flex flex-col gap-1">
            <div className="flex items-baseline gap-1.5 text-sm">
              <AuthorName person={c.author?.name} agent={c.agent} fallback="deleted user" />
              <span className="text-xs text-muted-foreground" title={c.created_at}>
                {relativeTime(c.created_at)}
              </span>
              {c.edited_at && !c.deleted && (
                <span className="text-xs text-muted-foreground" title={`Edited ${c.edited_at}`}>
                  (edited)
                </span>
              )}
            </div>
            {c.deleted ? (
              <div className="text-sm text-muted-foreground">Comment deleted.</div>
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
              <div className="text-sm break-words whitespace-pre-wrap">{c.body}</div>
            )}
            {!c.deleted && editing !== c.id && (canEditComment(who, c) || canDeleteComment(who, c)) && (
              <div className="flex items-baseline gap-2">
                {canEditComment(who, c) && (
                  <Button variant="link" size="xs" className="h-auto p-0 text-muted-foreground" onClick={() => setEditing(c.id)}>
                    Edit
                  </Button>
                )}
                {canDeleteComment(who, c) && (
                  <Button variant="link" size="xs" className="h-auto p-0 text-muted-foreground" onClick={() => onDelete(c)}>
                    Delete
                  </Button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {canComment(who) && <Separator />}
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
