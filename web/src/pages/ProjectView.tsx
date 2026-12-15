import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThreadAnchor } from "../api/comments";
import { ApiError } from "../api/client";
import { listThreads } from "../api/comments";
import {
  type FileFull,
  type FileInfo,
  type RevisionDetail,
  type Project,
  type Role,
  atLeast,
  createFile,
  deleteFile,
  getFile,
  getRevision,
  getRevisionFile,
  joinShare,
  listFiles,
  listMembers,
  publishRevision,
  renameFile,
  restoreRevision,
  resolveShare,
  saveFile,
  updateProject,
} from "../api/projects";
import { getShareToken } from "../api/shareToken";
import { CommentsList } from "../comments/CommentsList";
import { countsOfFile, totalOpen } from "../comments/markers";
import { ThreadPanel } from "../comments/ThreadPanel";
import { type AnchorRef, type Who, anchorIn, anchorOf, canComment } from "../comments/threads";
import { useComments } from "../comments/useComments";
import { type EditorDoc, useEditorPane } from "../editor/useEditorPane";
import { FileList } from "../project/FileList";
import { HistoryPanel } from "../project/HistoryPanel";
import { PublishModal } from "../project/PublishModal";
import { ProposalsPanel } from "../proposals/ProposalsPanel";
import { useOpenCount } from "../proposals/useProposals";
import { tableLabel } from "../inspector/describe";
import { type FileSaveState, type FileSaver, createFileSaver } from "../project/fileSaver";
import { validatePath } from "../project/paths";
import { ShareDialog } from "../project/ShareDialog";
import { useRealtime, useRealtimeConnected } from "../realtime/hooks";
import type { ProjectChange } from "../realtime/socket";
import { Link, navigate, parseProposalsParam, revisionPath, useThreadParam } from "../router";
import { AuthMenu, AuthModal } from "../ui/AuthMenu";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { DiagnosticList } from "../ui/DiagnosticList";
import { ConfirmModal, TextPromptModal } from "../ui/Modal";
import { RoleBadge } from "../ui/RoleBadge";
import { ThemeToggle } from "../ui/ThemeToggle";
import type { Env } from "../ui/env";
import { type CanvasEvents, useViewer } from "../viewer/useViewer";
import { ViewerShell } from "../viewer/ViewerShell";

/** The open file: its version (bumped by every save) and the saver (text + layout) bound to it. */
interface FileCtx {
  file: FileFull;
  ver: { v: number };
  saver: FileSaver;
}

type Dialog = { kind: "publish" } | { kind: "restore"; number: number } | { kind: "share" } | { kind: "new" } | { kind: "rename"; file: FileInfo } | { kind: "delete"; file: FileInfo };

/** What the right column shows for comments: the project list, or the threads of one anchor. */
type CommentsPanelState =
  | { kind: "list" }
  | { kind: "thread"; anchor: AnchorRef; compose: boolean; fromList: boolean; seq: number };

interface Props {
  project: Project;
  fileId: string | null;
  /** A published revision shown read-only instead of the draft. */
  revision: { number: number; path: string | null } | null;
  env: Env;
  onProject: (p: Project) => void;
  /** Re-fetch the project (its role may have changed). */
  onRefresh: () => void;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

export function ProjectView({ project, fileId, revision, env, onProject, onRefresh }: Props) {
  const { user } = env.auth;
  const pid = project.id;
  const canEdit = atLeast(project.role, "editor");
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  const cur = useRef<FileCtx | null>(null);
  const conflictRef = useRef(false);
  const [conflict, setConflictState] = useState(false);
  const setConflict = (v: boolean) => {
    conflictRef.current = v;
    setConflictState(v);
  };
  const [saveState, setSaveState] = useState<FileSaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [files, setFiles] = useState<FileInfo[] | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  // Proposals: the panel (also opened by the link back from a review) and a counter that follows the socket.
  const [proposalsOpen, setProposalsOpen] = useState(() => parseProposalsParam(location.search));
  const [proposalsKey, setProposalsKey] = useState(0);
  const [compareDraft, setCompareDraft] = useState<number | null>(null);
  const [rev, setRev] = useState<RevisionDetail | null>(null);
  /** Someone else saved the open file while this tab has no unsaved edits. */
  const [remoteUpdate, setRemoteUpdate] = useState(false);
  const readOnly = revision !== null;
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  const activeId = fileId ?? files?.[0]?.id ?? null;
  const activePath = files?.find((f) => f.id === activeId)?.path ?? "";

  // Comments: counts of the project (the open file's markers are a filter of them) and the right-column panel.
  const live = useRealtimeConnected();
  const comments = useComments(pid, user?.id, live);
  const { refresh: refreshComments } = comments;
  const markerFile = readOnly ? null : activeId;
  const fileCounts = useMemo(() => countsOfFile(comments.counts, markerFile), [comments.counts, markerFile]);
  const who: Who = { userId: user?.id ?? null, role: project.role };
  const mayComment = canComment(who) && !readOnly && activeId !== null;
  const [cpanel, setCpanel] = useState<CommentsPanelState | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [signIn, setSignIn] = useState(false);
  const commentSeq = useRef(0);

  // Viewers and commenters can move tables, but nothing is saved.
  const canvasEvents = useRef<CanvasEvents>({});
  const viewer = useViewer(
    env.theme.effective,
    (json) => {
      if (canEditRef.current) cur.current?.saver.scheduleLayout(json);
    },
    canvasEvents.current,
  );
  const { open: openInViewer, clear: clearViewer0, setSidebarOpen } = viewer;

  // The source shown in the code editor: the open file (editable for editors) or a revision (always read-only).
  const [doc, setDoc] = useState<EditorDoc | null>(null);
  const docSeq = useRef(0);
  const clearViewer = useCallback(() => {
    clearViewer0();
    setDoc(null);
  }, [clearViewer0]);
  const editor = useEditorPane({
    viewer,
    theme: env.theme.effective,
    doc,
    readOnly: !canEdit || revision !== null,
    onEdit: (get) => cur.current?.saver.scheduleText(get),
    onSave: () => void cur.current?.saver.flush(),
    comments: fileCounts,
    onComment: (a) => openAnchor(a, false),
  });

  const refreshFiles = useCallback(async () => {
    const list = await listFiles(pid);
    setFiles(list);
    return list;
  }, [pid]);

  useEffect(() => {
    refreshFiles().catch((e: unknown) => setFileError(errorMessage(e)));
  }, [refreshFiles, user?.id]);

  // No file in the URL: open the first one; no files at all: an empty canvas.
  useEffect(() => {
    if (fileId || !files || readOnly) return;
    const first = files[0];
    if (first) navigate(`/p/${pid}/f/${first.id}`, { replace: true });
    else {
      cur.current = null;
      clearViewer();
    }
  }, [fileId, files, pid, clearViewer, readOnly]);

  /** Makes `f` the open file: a saver for its text and layout, then the editor and the canvas. */
  const install = useCallback(
    async (f: FileFull, keepView: boolean) => {
      const ver = { v: f.version };
      const ctx: FileCtx = { file: f, ver, saver: null as unknown as FileSaver };
      ctx.saver = createFileSaver({
        save: async (body) => {
          const r = await saveFile(pid, f.id, { ...body, base_version: ver.v });
          ver.v = r.version;
        },
        isConflict: (e) => e instanceof ApiError && e.status === 409,
        onState: (s, err) => {
          if (cur.current !== ctx) return;
          setSaveState(s);
          setConflict(s === "conflict");
          if (s === "saved") refreshRef.current();
          setSaveError(s === "error" ? errorMessage(err) : null);
        },
      });
      cur.current = ctx;
      setRemoteUpdate(false);
      setConflict(false);
      setSaveState("idle");
      setSaveError(null);
      setDoc({ key: ++docSeq.current, text: f.text });
      await openInViewer(f.text, f.layout, { keepView });
    },
    [pid, openInViewer],
  );

  // Opens the file of the URL. Leaving it (another file, another page) flushes its pending layout save.
  useEffect(() => {
    if (!fileId) return;
    let cancelled = false;
    setFileError(null);
    setLoading(true);
    getFile(pid, fileId)
      .then((f) => (cancelled ? undefined : install(f, false)))
      .catch((e: unknown) => {
        if (cancelled) return;
        setFileError(e instanceof ApiError && e.status === 404 ? "File not found." : errorMessage(e));
        cur.current = null;
        clearViewer();
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      void cur.current?.saver.flush();
      cur.current = null;
    };
  }, [pid, fileId, user?.id, install, clearViewer]);

  // A revision of the URL: read-only; `cur` stays null, so nothing is saved.
  const revNumber = revision?.number ?? null;
  const revPath = revision?.path ?? null;
  useEffect(() => {
    if (revNumber === null) {
      setRev(null);
      return;
    }
    let cancelled = false;
    setFileError(null);
    setLoading(true);
    (async () => {
      const detail = await getRevision(pid, revNumber);
      if (cancelled) return;
      setRev(detail);
      const path = revPath ?? detail.files[0]?.path ?? null;
      if (path === null) {
        clearViewer();
        return;
      }
      if (revPath === null) {
        navigate(revisionPath(pid, revNumber, path), { replace: true });
        return;
      }
      const f = await getRevisionFile(pid, revNumber, path);
      if (cancelled) return;
      setDoc({ key: `r${revNumber}:${path}`, text: f.text });
      await openInViewer(f.text, f.layout, { keepView: false });
    })()
      .catch((e: unknown) => {
        if (cancelled) return;
        setFileError(e instanceof ApiError && e.status === 404 ? "Revision or file not found." : errorMessage(e));
        clearViewer();
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [pid, revNumber, revPath, user?.id, openInViewer, clearViewer]);

  // A last save as the page goes away (`keepalive` lets the request outlive it); and a warning when leaving with
  // unsaved changes.
  useEffect(() => {
    const onHide = () => {
      const c = cur.current;
      if (!c || !canEditRef.current) return;
      let body = null;
      try {
        body = c.saver.takePending();
      } catch {
        return; // the editor is gone
      }
      if (body) saveFile(pid, c.file.id, { ...body, base_version: c.ver.v }, { keepalive: true }).catch(() => {});
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (canEditRef.current && cur.current?.saver.unsaved) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [pid]);

  /** "Reload (discard my changes)": takes the server's version of the file. */
  const reload = async () => {
    const c = cur.current;
    if (!c) return;
    try {
      const f = await getFile(pid, c.file.id);
      c.saver.discard();
      await install(f, true);
      refreshFiles().catch(() => {});
    } catch (e) {
      setFileError(errorMessage(e));
    }
  };

  /** "Overwrite": takes the server's current version number and sends my changes on top of it. */
  const overwrite = async () => {
    const c = cur.current;
    if (!c) return;
    try {
      const f = await getFile(pid, c.file.id);
      c.ver.v = f.version;
      await c.saver.resume();
    } catch (e) {
      setFileError(errorMessage(e));
    }
  };

  // Live updates: the socket only says what changed (also in this user's other tabs); this tab refetches it.
  const resync = (what: ProjectChange) => {
    if (what === "comments") return refreshComments();
    if (what === "proposals") return setProposalsKey((k) => k + 1);
    onRefresh(); // has_unpublished_changes, latest_revision
    if (what === "revision") return setHistoryKey((k) => k + 1);
    refreshFiles()
      .then((list) => {
        const c = cur.current;
        const latest = c && list.find((f) => f.id === c.file.id);
        // Never replace the text under the editor: with unsaved edits the save will report the conflict as usual.
        if (c && latest && latest.version > c.ver.v && !c.saver.unsaved) setRemoteUpdate(true);
      })
      .catch(() => {});
  };
  const resyncRef = useRef(resync);
  resyncRef.current = resync;
  useRealtime("project_changed", (m) => {
    if (m.project_id === pid) resyncRef.current(m.what);
  });
  // Nothing is queued while the socket is down: after it comes back, look at everything again.
  const wasLive = useRef(live);
  useEffect(() => {
    if (live && !wasLive.current) for (const what of ["comments", "revision", "files", "proposals"] as const) resyncRef.current(what);
    wasLive.current = live;
  }, [live]);

  // "Join project": shown to a signed-in user who arrived via a link that gives more than their membership.
  const token = getShareToken(pid);
  const [joinRole, setJoinRole] = useState<Role | null>(null);
  const [joinTick, setJoinTick] = useState(0);
  useEffect(() => {
    if (!token || !user) {
      setJoinRole(null);
      return;
    }
    let cancelled = false;
    Promise.all([resolveShare(token), listMembers(pid)])
      .then(([link, members]) => {
        const mine = members.find((m) => m.user.id === user.id)?.role;
        if (!cancelled) setJoinRole(!mine || !atLeast(mine, link.role) ? link.role : null);
      })
      .catch(() => !cancelled && setJoinRole(null));
    return () => {
      cancelled = true;
    };
  }, [token, user, pid, joinTick]);
  const join = async () => {
    if (!token) return;
    try {
      await joinShare(token);
      setJoinTick((n) => n + 1);
      onRefresh();
    } catch (e) {
      setFileError(errorMessage(e));
    }
  };

  const publish = async (message: string) => {
    // Pending layout saves first, so the snapshot has the layout as it looks on screen.
    await cur.current?.saver.flush();
    await publishRevision(pid, message);
    setHistoryKey((k) => k + 1);
    onRefresh();
  };

  const backToDraft = () => {
    const path = rev?.files.find((f) => f.path === revPath)?.path ?? revPath;
    const file = files?.find((f) => f.path === path);
    navigate(file ? `/p/${pid}/f/${file.id}` : `/p/${pid}`);
  };

  const { schema } = viewer;

  /** Opens the threads of an anchor of the open file; `compose`: with the "new thread" box. */
  const openAnchor = (a: ThreadAnchor, compose: boolean) => {
    if (activeId === null) return;
    setHistoryOpen(false);
    setProposalsOpen(false);
    setCompareDraft(null);
    setCpanel({ kind: "thread", anchor: anchorIn(activeId, activePath, a), compose, fromList: false, seq: ++commentSeq.current });
  };
  /** Starts a comment on a table (`column` null) or a column, by schema indices. */
  const startComment = (ti: number, column: number | null) => {
    const t = schema?.tables[ti];
    if (!t || !mayComment) return;
    openAnchor({ table: t.id, column: column === null ? null : (t.columns[column]?.name ?? null) }, true);
  };
  const startCommentRef = useRef(startComment);
  startCommentRef.current = startComment;
  const onInspectorComment = useCallback((ti: number, column: number | null) => startCommentRef.current(ti, column), []);

  // Canvas: a click on a badge opens its threads; a right click on a row or header offers to comment.
  canvasEvents.current.onBadge = (a) => openAnchor(a, false);
  canvasEvents.current.onContextMenu = (hit, x, y) => {
    const t = schema?.tables[hit.table];
    if (!t || !mayComment) return false;
    const label = tableLabel(t);
    const col = hit.column === null ? undefined : t.columns[hit.column];
    setMenu({
      x,
      y,
      items: [{ label: col ? `Comment on ${label}.${col.name}` : `Comment on ${label}`, onClick: () => startComment(hit.table, hit.column) }],
    });
    return true;
  };

  const { setComments: setViewerComments } = viewer;
  useEffect(() => setViewerComments(fileCounts), [fileCounts, setViewerComments]);

  // C: comment on the selected table.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyC" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (t instanceof Element && (t.closest(".cm-editor") || t.closest("[contenteditable=true]"))) return;
      if (document.querySelector(".modal-backdrop")) return;
      if (viewer.selected.length !== 1) return;
      e.preventDefault();
      startCommentRef.current(viewer.selected[0]!, null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewer.selected]);

  /** A thread chosen in the list: switch to its file (if it still exists) and show it. */
  const openThread = (anchor: AnchorRef) => {
    if (anchor.fileId !== null && (anchor.fileId !== activeId || readOnly)) navigate(`/p/${pid}/f/${anchor.fileId}`);
    setCpanel({ kind: "thread", anchor, compose: false, fromList: true, seq: ++commentSeq.current });
  };

  const showOnCanvas = (a: AnchorRef): (() => void) | undefined => {
    if (!schema || readOnly || loading || a.fileId === null || a.fileId !== activeId) return undefined;
    const ti = schema.tables.findIndex((t) => t.id === a.table);
    return ti >= 0 && viewer.available.has(ti) ? () => viewer.pick(ti) : undefined;
  };

  // `?thread=<id>` (from a notification): show that thread's panel, in its file. The param is consumed.
  const threadParam = useThreadParam();
  const [pendingThread, setPendingThread] = useState<string | null>(threadParam);
  useEffect(() => {
    if (threadParam) setPendingThread(threadParam);
  }, [threadParam]);
  const view = useRef({ activeId, readOnly });
  view.current = { activeId, readOnly };
  const filesLoaded = files !== null;
  useEffect(() => {
    if (!pendingThread || !filesLoaded) return;
    let cancelled = false;
    const done = (path: string) => {
      navigate(path, { replace: true }); // without the query
      setPendingThread(null);
    };
    listThreads(pid, { status: "all" }).then(
      (threads) => {
        if (cancelled) return;
        const t = threads.find((x) => x.id === pendingThread);
        if (!t) return done(location.pathname);
        const anchor = anchorOf(t);
        const other = t.file_id !== null && (t.file_id !== view.current.activeId || view.current.readOnly);
        done(other ? `/p/${pid}/f/${t.file_id}` : location.pathname);
        setHistoryOpen(false);
        setProposalsOpen(false);
        setCompareDraft(null);
        setCpanel({ kind: "thread", anchor, compose: false, fromList: false, seq: ++commentSeq.current });
      },
      () => !cancelled && done(location.pathname),
    );
    return () => {
      cancelled = true;
    };
  }, [pendingThread, filesLoaded, pid]);

  // The link back from a review (`?panel=proposals`) opens the panel; the param is consumed.
  useEffect(() => {
    if (parseProposalsParam(location.search)) navigate(location.pathname, { replace: true });
  }, [fileId]);
  const openProposals = useOpenCount(pid, proposalsKey, live);

  const diagnostics = schema?.diagnostics ?? [];
  const sourceReadOnly = !canEdit || readOnly;
  const shownError = fileError ?? viewer.error;

  return (
    <ViewerShell
      viewer={viewer}
      header={
        <>
          {user ? (
            <Link to="/" className="back" title="All projects">
              ← Projects
            </Link>
          ) : (
            <Link to="/" className="brand">
              <strong>Schematic</strong>
            </Link>
          )}
          <ProjectName project={project} canEdit={canEdit} onProject={onProject} />
          <RoleBadge role={project.role} />
          {!canEdit && <span className="muted">View only</span>}
          {schema && (
            <button
              className="link muted"
              title="Show diagnostics"
              onClick={() => {
                setSidebarOpen(true);
                setDiagOpen((o) => !o);
              }}
            >
              {diagnostics.length} {diagnostics.length === 1 ? "diagnostic" : "diagnostics"}
            </button>
          )}
          {canEdit && !readOnly && <SaveIndicator state={saveState} error={saveError} />}
          <StatusText project={project} viewing={revision?.number ?? null} />
          {viewer.selected.length > 0 && <span data-testid="selection">{viewer.selected.length} selected</span>}
          {shownError && <span className="error ellipsis">{shownError}</span>}
          <span className="grow" />
          {joinRole && (
            <button className="primary" onClick={() => void join()}>
              Join project
            </button>
          )}
          {doc && (
            <button
              aria-pressed={editor.open}
              title={`${editor.open ? "Hide" : "Show"} the source${sourceReadOnly ? " (read only)" : ""} (${/Mac/.test(navigator.userAgent) ? "⌘E" : "Ctrl+E"})`}
              onClick={editor.toggle}
            >
              Editor
            </button>
          )}
          {canEdit && !readOnly && (
            <button
              className={project.has_unpublished_changes ? "primary" : undefined}
              disabled={!project.has_unpublished_changes}
              title={
                project.has_unpublished_changes
                  ? "Publish the draft as a new revision"
                  : project.latest_revision !== null
                    ? `No changes since revision ${project.latest_revision}`
                    : "Nothing to publish yet"
              }
              onClick={() => setDialog({ kind: "publish" })}
            >
              Publish
            </button>
          )}
          <button
            aria-pressed={cpanel !== null}
            title="Comments of the project"
            onClick={() => {
              setHistoryOpen(false);
              setProposalsOpen(false);
              setCompareDraft(null);
              setCpanel((c) => (c?.kind === "list" ? null : { kind: "list" }));
            }}
          >
            Comments{totalOpen(comments.counts) > 0 ? ` (${totalOpen(comments.counts)})` : ""}
          </button>
          <button
            aria-pressed={historyOpen}
            onClick={() => {
              setCpanel(null);
              setProposalsOpen(false);
              setHistoryOpen((o) => !o);
            }}
          >
            History
          </button>
          <button
            aria-pressed={proposalsOpen}
            title="Changes proposed for review"
            onClick={() => {
              setCpanel(null);
              setHistoryOpen(false);
              setCompareDraft(null);
              setProposalsOpen((o) => !o);
            }}
          >
            Proposals{openProposals > 0 ? <span className="count-badge">{openProposals}</span> : null}
          </button>
          {canEdit && <button onClick={() => setDialog({ kind: "share" })}>Share</button>}
          <ThemeToggle pref={env.theme.pref} onChange={env.theme.setPref} />
          <AuthMenu user={user} onUser={env.auth.setUser} onSignOut={env.auth.signOut} />
        </>
      }
      sidebarTop={
        revision ? (
          <RevisionFiles projectId={pid} number={revision.number} rev={rev} active={revPath} />
        ) : (
          <FileList
            projectId={pid}
            files={files}
            activeId={activeId}
            canEdit={canEdit}
            onNew={() => setDialog({ kind: "new" })}
            onRename={(file) => setDialog({ kind: "rename", file })}
            onDelete={(file) => setDialog({ kind: "delete", file })}
          />
        )
      }
      onComment={mayComment ? onInspectorComment : undefined}
      panel={
        cpanel?.kind === "list" ? (
          <CommentsList
            projectId={pid}
            refreshKey={comments.tick}
            currentFileId={readOnly ? null : activeId}
            onOpen={(t) => openThread(anchorOf(t))}
            onClose={() => setCpanel(null)}
          />
        ) : cpanel?.kind === "thread" ? (
          <ThreadPanel
            key={cpanel.seq}
            projectId={pid}
            anchor={cpanel.anchor}
            compose={cpanel.compose}
            who={who}
            refreshKey={comments.tick}
            onMutated={refreshComments}
            onShow={showOnCanvas(cpanel.anchor)}
            onBack={cpanel.fromList ? () => setCpanel({ kind: "list" }) : undefined}
            onClose={() => setCpanel(null)}
            onSignIn={() => setSignIn(true)}
          />
        ) : proposalsOpen ? (
          <ProposalsPanel projectId={pid} refreshKey={proposalsKey} onClose={() => setProposalsOpen(false)} />
        ) : historyOpen ? (
          <HistoryPanel
            projectId={pid}
            refreshKey={historyKey}
            active={revision?.number ?? null}
            compareWithDraft={compareDraft}
            onCloseCompare={() => setCompareDraft(null)}
            onClose={() => {
              setHistoryOpen(false);
              setCompareDraft(null);
            }}
          />
        ) : undefined
      }
      sidebarBottom={
        diagOpen && diagnostics.length > 0 ? (
          <div className="diag-panel">
            <DiagnosticList items={diagnostics} onPick={doc ? editor.gotoDiagnostic : undefined} />
          </div>
        ) : null
      }
      editor={editor.pane}
      editorOpen={editor.open}
      overlay={
        <>
          {revision && (
            <div className="banner revision-banner" role="status">
              <span>
                Viewing revision {revision.number}
                {rev ? ` — ${rev.message}` : ""}
              </span>
              <button onClick={backToDraft}>Back to draft</button>
              <button
                className="plain"
                onClick={() => {
                  setProposalsOpen(false);
                  setHistoryOpen(true);
                  setCompareDraft(revision.number);
                }}
              >
                Compare with draft
              </button>
              {canEdit && (
                <button className="plain" onClick={() => setDialog({ kind: "restore", number: revision.number })}>
                  Restore this revision
                </button>
              )}
            </div>
          )}
          {conflict && !readOnly && (
            <div className="banner" role="alert">
              <span>This file was changed elsewhere.</span>
              <button onClick={() => void reload()}>Reload (discard my changes)</button>
              <button className="plain" onClick={() => void overwrite()}>
                Overwrite
              </button>
            </div>
          )}
          {remoteUpdate && !conflict && !readOnly && (
            <div className="banner" role="status">
              <span>Updated by someone.</span>
              <button onClick={() => void reload()}>Reload</button>
              <button className="plain" onClick={() => setRemoteUpdate(false)}>
                Dismiss
              </button>
            </div>
          )}
          {!readOnly && files && files.length === 0 && !fileId && <div className="canvas-note">This project has no files{canEdit ? " yet." : "."}</div>}
          {loading && !schema && <div className="canvas-note">Loading…</div>}
        </>
      }
    >
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {signIn && (
        <AuthModal
          onClose={() => setSignIn(false)}
          onUser={(u) => {
            env.auth.setUser(u);
            setSignIn(false);
          }}
        />
      )}
      {dialog?.kind === "publish" && <PublishModal onPublish={publish} onClose={() => setDialog(null)} />}
      {dialog?.kind === "restore" && (
        <ConfirmModal
          title={`Restore revision ${dialog.number}`}
          message={
            <>
              This replaces all draft files with the files of revision {dialog.number}: changed files get that text and
              layout, missing files are created and files that are not in the revision are deleted. Unpublished changes
              in the draft are lost. No new revision is created.
            </>
          }
          confirmLabel="Restore"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await restoreRevision(pid, dialog.number);
            await refreshFiles();
            setCompareDraft(null);
            onRefresh();
            navigate(`/p/${pid}`);
          }}
        />
      )}
      {dialog?.kind === "share" && (
        <ShareDialog project={project} user={user} onClose={() => setDialog(null)} onChanged={onRefresh} />
      )}
      {dialog?.kind === "new" && (
        <TextPromptModal
          title="New file"
          label="Path"
          initial="schema.schm"
          confirmLabel="Create"
          hint="The path must end with .schm, e.g. billing/tables.schm"
          validate={validatePath}
          onClose={() => setDialog(null)}
          onSubmit={async (path) => {
            const f = await createFile(pid, path);
            await refreshFiles();
            navigate(`/p/${pid}/f/${f.id}`);
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <TextPromptModal
          title="Rename file"
          label="Path"
          initial={dialog.file.path}
          confirmLabel="Rename"
          hint="The path must end with .schm"
          validate={validatePath}
          onClose={() => setDialog(null)}
          onSubmit={async (path) => {
            await renameFile(pid, dialog.file.id, path);
            await refreshFiles();
          }}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmModal
          title="Delete file"
          message={
            <>
              Delete <strong>{dialog.file.path}</strong>? This cannot be undone.
            </>
          }
          confirmLabel="Delete"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await deleteFile(pid, dialog.file.id);
            await refreshFiles();
            if (dialog.file.id === activeId) {
              navigate(`/p/${pid}`, { replace: true });
            }
          }}
        />
      )}
    </ViewerShell>
  );
}

function StatusText({ project, viewing }: { project: Project; viewing: number | null }) {
  if (viewing !== null) return <span className="muted status-text">Revision {viewing}</span>;
  if (project.has_unpublished_changes) return <span className="status-text unpublished">Draft · unpublished changes</span>;
  if (project.latest_revision !== null) return <span className="muted status-text">Revision {project.latest_revision}</span>;
  return null;
}

/** The files of the shown revision (read-only list). */
function RevisionFiles({ projectId, number, rev, active }: { projectId: string; number: number; rev: RevisionDetail | null; active: string | null }) {
  return (
    <div className="files">
      <div className="files-head">
        <span>Files in revision {number}</span>
      </div>
      {rev === null ? (
        <div className="list-note">Loading…</div>
      ) : (
        <ul className="plain">
          {rev.files.map((f) => (
            <li key={f.path} className={`file${f.path === active ? " active" : ""}`}>
              <Link to={revisionPath(projectId, number, f.path)} className="ellipsis" title={f.path}>
                {f.path}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SaveIndicator({ state, error }: { state: FileSaveState; error: string | null }) {
  if (state === "error" && error) return <span className="error ellipsis">Save failed: {error}</span>;
  if (state === "dirty" || state === "conflict") return <span className="muted save-state dirty">Unsaved changes</span>;
  if (state === "saving") return <span className="muted save-state">Saving…</span>;
  if (state === "saved") return <span className="muted save-state">Saved</span>;
  return null;
}

/** The project name; editors click it to rename the project. */
function ProjectName({ project, canEdit, onProject }: { project: Project; canEdit: boolean; onProject: (p: Project) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(project.name);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);

  const commit = async () => {
    if (done.current) return;
    done.current = true;
    const name = value.trim();
    if (name === "" || name === project.name) return setEditing(false);
    try {
      const p = await updateProject(project.id, { name });
      onProject({ ...project, ...p, role: project.role });
      setEditing(false);
    } catch (e) {
      setError(errorMessage(e));
      done.current = false;
    }
  };

  if (!canEdit) return <strong className="project-name ellipsis">{project.name}</strong>;
  if (!editing) {
    return (
      <button
        className="link project-name ellipsis"
        title="Rename project"
        onClick={() => {
          done.current = false;
          setValue(project.name);
          setError(null);
          setEditing(true);
        }}
      >
        <strong>{project.name}</strong>
      </button>
    );
  }
  return (
    <>
      <input
        className="name-input"
        autoFocus
        value={value}
        maxLength={100}
        aria-label="Project name"
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") void commit();
          else if (e.key === "Escape") {
            done.current = true;
            setEditing(false);
          }
        }}
      />
      {error && <span className="error">{error}</span>}
    </>
  );
}
