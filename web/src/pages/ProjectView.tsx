import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThreadAnchor } from "../api/comments";
import { ApiError } from "../api/client";
import { listThreads } from "../api/comments";
import {
  type DiffFile,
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
import { FileList, FileMarkSymbol } from "../project/FileList";
import { CompareControl } from "../project/CompareControl";
import { ComparePanel } from "../project/ComparePanel";
import { type FileMark, baseRef, compareTitle, effectiveTarget, legendLabels, markFiles } from "../project/compare";
import { loadBaseFile, loadCompare, useRevisionDiff } from "../project/compareBase";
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
import { type CompareTarget, Link, draftPath, navigate, parseChangesParam, parseCompareParam, parseProposalsParam, revisionPath, useSearch, useThreadParam } from "../router";
import { AuthMenu, AuthModal } from "../ui/AuthMenu";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { DiagnosticList } from "../ui/DiagnosticList";
import { ConfirmModal, TextPromptModal } from "../ui/Modal";
import { RoleBadge } from "../ui/RoleBadge";
import { ThemeMenu } from "../ui/ThemeToggle";
import { IconButton } from "../ui/IconButton";
import { Banner, CanvasNote } from "../ui/Banner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ArrowLeft, Code, Ellipsis, GitCompareArrows, GitPullRequest, History, MessageSquare, Share2, TriangleAlert } from "lucide-react";
import type { Env } from "../ui/env";
import { DiffLegend } from "../viewer/DiffLegend";
import { type CanvasEvents, parseSchema, useViewer } from "../viewer/useViewer";
import { ViewerShell } from "../viewer/ViewerShell";
import { ExportMenu } from "../export/ExportMenu";
import { ArrangeMenu } from "../viewer/ArrangeMenu";
import { exportBaseName } from "../export/options";
import { fetchServerExport } from "../export/text";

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
  // The visual diff: a revision against another version (`?compare=`), or the draft against the latest revision (`?changes=1`).
  const search = useSearch();
  const [diffPanelOpen, setDiffPanelOpen] = useState(true);
  const [revTexts, setRevTexts] = useState<{ base: string; next: string } | null>(null);
  const [rev, setRev] = useState<RevisionDetail | null>(null);
  /** Someone else saved the open file while this tab has no unsaved edits. */
  const [remoteUpdate, setRemoteUpdate] = useState(false);
  const readOnly = revision !== null;
  const compareTarget: CompareTarget | null = revision ? effectiveTarget(parseCompareParam(search), revision.number) : null;
  const compareKey = compareTarget ? JSON.stringify(compareTarget) : "";
  const latest = project.latest_revision;
  /** The draft is shown with its unpublished changes highlighted against the latest revision. */
  const changesOn = !readOnly && latest !== null && parseChangesParam(search);
  const changesRef = useRef(changesOn);
  changesRef.current = changesOn;
  const latestRef = useRef(latest);
  latestRef.current = latest;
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
  const { open: openInViewer, clear: clearViewer0, setSidebarOpen, setCompare, currentLayout } = viewer;
  const sourceRef = useRef(viewer.source);
  sourceRef.current = viewer.source;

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
    if (first) navigate(draftPath(pid, first.id, parseChangesParam(location.search)), { replace: true });
    else {
      cur.current = null;
      clearViewer();
    }
  }, [fileId, files, pid, clearViewer, readOnly]);

  // The base of the unpublished changes (the file in the latest revision) is parsed once per (latest revision, path),
  // not per edit: the viewer only classifies the tables of each new parse against it.
  const baseCache = useRef<{ key: string; value: ReturnType<typeof loadCompare> } | null>(null);
  /** Sets (or clears) the comparison of the viewer for the draft file `path`; a failure shows an error and compares nothing. */
  const prepareChanges = useCallback(
    async (path: string) => {
      const base = latestRef.current;
      if (!changesRef.current || base === null) return setCompare(null);
      const key = `${pid}:${base}:${path}`;
      let entry = baseCache.current;
      if (entry?.key !== key) {
        const e = { key, value: loadCompare(pid, base, path) };
        e.value.catch(() => {
          if (baseCache.current === e) baseCache.current = null;
        });
        baseCache.current = entry = e;
      }
      try {
        setCompare(await entry.value);
      } catch (e) {
        setCompare(null);
        setFileError(errorMessage(e));
      }
    },
    [pid, setCompare],
  );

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
      await prepareChanges(f.path);
      await openInViewer(f.text, f.layout, { keepView });
    },
    [pid, openInViewer, prepareChanges],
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

  // "Show unpublished changes" switched, or a revision was published: compare the open file again, keeping the view.
  const changesBase = changesOn ? latest : null;
  const activePathRef = useRef(activePath);
  activePathRef.current = activePath;
  useEffect(() => {
    const c = cur.current;
    if (!c) return;
    let cancelled = false;
    (async () => {
      await prepareChanges(activePathRef.current || c.file.path);
      if (cancelled || cur.current !== c) return;
      await openInViewer(sourceRef.current, await currentLayout(), { keepView: true });
    })().catch((e: unknown) => !cancelled && setFileError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
    // only when the base changes: not on every render of the open file
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changesBase]);

  // A revision of the URL: read-only; `cur` stays null, so nothing is saved. With `?compare=` the revision's file is
  // marked against the same file of the base (the previous revision, another one, or the draft).
  const revNumber = revision?.number ?? null;
  const revPath = revision?.path ?? null;
  const shownRev = useRef("");
  useEffect(() => {
    if (revNumber === null) {
      setRev(null);
      setRevTexts(null);
      shownRev.current = "";
      return;
    }
    let cancelled = false;
    setFileError(null);
    setLoading(true);
    (async () => {
      const detail = await getRevision(pid, revNumber);
      if (cancelled) return;
      setRev(detail);
      const target = effectiveTarget(parseCompareParam(location.search), revNumber);
      const path = revPath ?? detail.files[0]?.path ?? null;
      if (path === null) {
        clearViewer();
        return;
      }
      if (revPath === null) {
        navigate(revisionPath(pid, revNumber, path, target), { replace: true });
        return;
      }
      const base = target ? baseRef(target, revNumber) : null;
      // A path only the base has (a removed file) is not in the revision: it is shown empty, all of it as ghosts.
      const [mine, theirs] = await Promise.all([
        getRevisionFile(pid, revNumber, path).catch((e: unknown) => {
          if (base !== null && e instanceof ApiError && e.status === 404) return null;
          throw e;
        }),
        base === null ? null : loadBaseFile(pid, base, path),
      ]);
      if (cancelled) return;
      if (!mine && !theirs) throw new ApiError(404, "not_found", "Revision or file not found.");
      const text = mine?.text ?? "";
      const baseSchema = theirs ? await parseSchema(theirs.text) : null;
      if (cancelled) return;
      setCompare(base === null ? null : { schema: baseSchema, layout: theirs?.layout ?? "" });
      setRevTexts(base === null ? null : { base: theirs?.text ?? "", next: text });
      setDoc({ key: `r${revNumber}:${path}`, text });
      const key = `${revNumber}:${path}`;
      const keep = shownRev.current === key;
      shownRev.current = key;
      await openInViewer(text, mine?.layout ?? "", { keepView: keep });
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
  }, [pid, revNumber, revPath, compareKey, user?.id, openInViewer, clearViewer, setCompare]);

  // The same comparison as a list of changed files (for the file list and the side panel).
  const revDiff = useRevisionDiff(pid, compareTarget ? revNumber : null, compareTarget && revNumber !== null ? baseRef(compareTarget, revNumber) : null);
  const draftDiff = useRevisionDiff(pid, changesOn ? latest : null, changesOn ? "draft" : null, `${project.updated_at}|${project.has_unpublished_changes}|${saveState === "saved"}`);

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
    navigate(draftPath(pid, file?.id ?? null));
  };

  const { schema } = viewer;

  /** A table of the schema that is a ghost of the comparison (removed since the latest revision): it has no source and no threads. */
  const isGhost = (ti: number) => ti >= (viewer.parsed?.tables.length ?? Infinity);

  /** Opens the threads of an anchor of the open file; `compose`: with the "new thread" box. */
  const openAnchor = (a: ThreadAnchor, compose: boolean) => {
    if (activeId === null) return;
    setHistoryOpen(false);
    setProposalsOpen(false);
    setCpanel({ kind: "thread", anchor: anchorIn(activeId, activePath, a), compose, fromList: false, seq: ++commentSeq.current });
  };
  /** Starts a comment on a table (`column` null) or a column, by schema indices. */
  const startComment = (ti: number, column: number | null) => {
    const t = schema?.tables[ti];
    if (!t || !mayComment || isGhost(ti)) return;
    openAnchor({ table: t.id, column: column === null ? null : (t.columns[column]?.name ?? null) }, true);
  };
  const startCommentRef = useRef(startComment);
  startCommentRef.current = startComment;
  const onInspectorComment = useCallback((ti: number, column: number | null) => startCommentRef.current(ti, column), []);

  // Canvas: a click on a badge opens its threads; a right click on a row or header offers to comment.
  canvasEvents.current.onBadge = (a) => openAnchor(a, false);
  canvasEvents.current.onContextMenu = (hit, x, y) => {
    const t = schema?.tables[hit.table];
    if (!t || !mayComment || isGhost(hit.table)) return false;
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

  // Exports: the open file of the draft, or of the revision being viewed. SQL and Mongoose are made by the server from
  // the saved file, so pending edits are saved first.
  const exportPath = revision ? (revision.path ?? rev?.files[0]?.path ?? "") : activePath;
  const exportBase = exportBaseName(project.name, exportPath, revision?.number ?? null);
  const generateExport =
    exportPath && !loading
      ? async (format: "sql" | "mongoose") => {
          if (!readOnly) await cur.current?.saver.flush();
          return fetchServerExport(pid, format, { path: exportPath, revision: revision?.number ?? null });
        }
      : null;

  const toggleChanges = () => navigate(`${location.pathname}${changesOn ? "" : "?changes=1"}`, { replace: true });
  const toggleComments = () => {
    setHistoryOpen(false);
    setProposalsOpen(false);
    setCpanel((c) => (c?.kind === "list" ? null : { kind: "list" }));
  };
  const toggleHistory = () => {
    setCpanel(null);
    setProposalsOpen(false);
    setHistoryOpen((o) => !o);
  };
  const toggleProposals = () => {
    setCpanel(null);
    setHistoryOpen(false);
    setProposalsOpen((o) => !o);
  };

  return (
    <ViewerShell
      viewer={viewer}
      header={
        <>
          {user ? (
            <Button asChild variant="ghost" size="sm" className="shrink-0 gap-1 px-2 text-primary">
              <Link to="/" title="All projects">
                <ArrowLeft />
                Projects
              </Link>
            </Button>
          ) : (
            <Link to="/" className="shrink-0 font-semibold whitespace-nowrap">
              Schematic
            </Link>
          )}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ProjectName project={project} canEdit={canEdit} onProject={onProject} />
            <RoleBadge role={project.role} />
            {!canEdit && <span className="hidden text-muted-foreground xl:inline">View only</span>}
            <StatusText project={project} viewing={revision?.number ?? null} />
            {canEdit && !readOnly && <SaveIndicator state={saveState} error={saveError} />}
            {viewer.selected.length > 0 && (
              <span data-testid="selection" className="hidden whitespace-nowrap text-muted-foreground xl:inline">
                {viewer.selected.length} selected
              </span>
            )}
            {shownError && <span className="min-w-0 truncate text-destructive">{shownError}</span>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {schema && (
              <IconButton
                label={`${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}`}
                tip="Show diagnostics"
                className={cn("w-auto gap-1 px-2", diagnostics.length > 0 && "text-warning")}
                onClick={() => {
                  setSidebarOpen(true);
                  setDiagOpen((o) => !o);
                }}
              >
                <TriangleAlert />
                <span className="tabular-nums">{diagnostics.length}</span>
              </IconButton>
            )}
            {joinRole && (
              <Button size="sm" onClick={() => void join()}>
                Join project
              </Button>
            )}
            {doc && (
              <IconButton
                label="Editor"
                tip={`${editor.open ? "Hide" : "Show"} the source${sourceReadOnly ? " (read only)" : ""} (${/Mac/.test(navigator.userAgent) ? "⌘E" : "Ctrl+E"})`}
                pressed={editor.open}
                onClick={editor.toggle}
                className="max-lg:hidden"
              >
                <Code />
              </IconButton>
            )}
            {!readOnly && latest !== null && (
              <IconButton
                label="Show unpublished changes"
                tip={
                  changesOn
                    ? `Stop highlighting the changes since revision ${latest}`
                    : `Highlight what the draft changes since revision ${latest}: new, changed and removed tables`
                }
                pressed={changesOn}
                onClick={toggleChanges}
                className="max-lg:hidden"
              >
                <GitCompareArrows />
              </IconButton>
            )}
            <IconButton
              label="Comments"
              tip="Comments of the project"
              pressed={cpanel !== null}
              onClick={toggleComments}
              className="max-lg:hidden"
            >
              <MessageSquare />
              {totalOpen(comments.counts) > 0 && <CountDot n={totalOpen(comments.counts)} />}
            </IconButton>
            <IconButton label="History" tip="Revision history" pressed={historyOpen} onClick={toggleHistory} className="max-lg:hidden">
              <History />
            </IconButton>
            <IconButton label="Proposals" tip="Changes proposed for review" pressed={proposalsOpen} onClick={toggleProposals} className="max-lg:hidden">
              <GitPullRequest />
              {openProposals > 0 && <CountDot n={openProposals} />}
            </IconButton>
            <ArrangeMenu viewer={viewer} saves={canEdit && !readOnly} />
            <ExportMenu viewer={viewer} theme={env.theme.effective} baseName={exportBase} generate={generateExport} />
            {canEdit && (
              <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "share" })}>
                <Share2 />
                Share
              </Button>
            )}
            {canEdit && !readOnly && (
              <Button
                size="sm"
                variant={project.has_unpublished_changes ? "default" : "outline"}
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
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="More" className="lg:hidden">
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {doc && (
                  <DropdownMenuCheckboxItem checked={editor.open} onCheckedChange={() => editor.toggle()}>
                    Editor
                  </DropdownMenuCheckboxItem>
                )}
                {!readOnly && latest !== null && (
                  <DropdownMenuCheckboxItem checked={changesOn} onCheckedChange={() => toggleChanges()}>
                    Show unpublished changes
                  </DropdownMenuCheckboxItem>
                )}
                <DropdownMenuCheckboxItem checked={cpanel !== null} onCheckedChange={() => toggleComments()}>
                  Comments{totalOpen(comments.counts) > 0 ? ` (${totalOpen(comments.counts)})` : ""}
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem checked={historyOpen} onCheckedChange={() => toggleHistory()}>
                  History
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem checked={proposalsOpen} onCheckedChange={() => toggleProposals()}>
                  Proposals{openProposals > 0 ? ` (${openProposals})` : ""}
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <ThemeMenu pref={env.theme.pref} onChange={env.theme.setPref} />
            <AuthMenu user={user} onUser={env.auth.setUser} onSignOut={env.auth.signOut} />
          </div>
        </>
      }
      sidebarTop={
        revision ? (
          <RevisionFiles
            projectId={pid}
            number={revision.number}
            rev={rev}
            active={revPath}
            compare={compareTarget}
            diff={revDiff.files}
          />
        ) : (
          <FileList
            projectId={pid}
            files={files}
            activeId={activeId}
            canEdit={canEdit}
            changes={changesOn}
            diff={changesOn ? draftDiff.files : null}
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
            compare={compareTarget}
            onClose={() => setHistoryOpen(false)}
          />
        ) : revision && compareTarget && diffPanelOpen ? (
          <ComparePanel
            viewing={revision.number}
            target={compareTarget}
            path={revPath}
            texts={revTexts}
            diff={revDiff}
            onClose={() => setDiffPanelOpen(false)}
          />
        ) : undefined
      }
      sidebarBottom={
        diagOpen && diagnostics.length > 0 ? (
          <div className="max-h-[38%] flex-none overflow-y-auto border-t p-2">
            <DiagnosticList items={diagnostics} onPick={doc ? editor.gotoDiagnostic : undefined} />
          </div>
        ) : null
      }
      editor={editor.pane}
      editorOpen={editor.open}
      overlay={
        <>
          {revision && (
            <Banner role="status" className="max-w-[90%]">
              <span>
                Viewing revision {revision.number}
                {rev ? ` — ${rev.message}` : ""}
              </span>
              <Button size="sm" onClick={backToDraft}>
                Back to draft
              </Button>
              <CompareControl
                projectId={pid}
                viewing={revision.number}
                target={compareTarget}
                onChange={(t) => {
                  setDiffPanelOpen(true);
                  navigate(revisionPath(pid, revision.number, revPath, t), { replace: true });
                }}
              />
              {compareTarget && (
                <>
                  <span className="text-muted-foreground">{compareTitle(compareTarget, revision.number)}</span>
                  <Button variant="outline" size="sm" aria-pressed={diffPanelOpen} title="Show the list of changes" onClick={() => setDiffPanelOpen((o) => !o)}>
                    Changes
                  </Button>
                </>
              )}
              {canEdit && (
                <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "restore", number: revision.number })}>
                  Restore this revision
                </Button>
              )}
            </Banner>
          )}
          {conflict && !readOnly && (
            <Banner role="alert">
              <span>This file was changed elsewhere.</span>
              <Button size="sm" onClick={() => void reload()}>
                Reload (discard my changes)
              </Button>
              <Button variant="outline" size="sm" onClick={() => void overwrite()}>
                Overwrite
              </Button>
            </Banner>
          )}
          {remoteUpdate && !conflict && !readOnly && (
            <Banner role="status">
              <span>Updated by someone.</span>
              <Button size="sm" onClick={() => void reload()}>
                Reload
              </Button>
              <Button variant="outline" size="sm" onClick={() => setRemoteUpdate(false)}>
                Dismiss
              </Button>
            </Banner>
          )}
          {!readOnly && files && files.length === 0 && !fileId && <CanvasNote>This project has no files{canEdit ? " yet." : "."}</CanvasNote>}
          {viewer.marks && (
            <DiffLegend marks={viewer.marks} theme={env.theme.effective} labels={revision && compareTarget ? legendLabels(compareTarget, revision.number) : undefined} />
          )}
          {loading && !schema && <CanvasNote>Loading…</CanvasNote>}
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

function CountDot({ n }: { n: number }) {
  return (
    <span className="pointer-events-none absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-none font-medium text-primary-foreground">
      {n}
    </span>
  );
}

function StatusText({ project, viewing }: { project: Project; viewing: number | null }) {
  const cls = "hidden whitespace-nowrap text-muted-foreground xl:inline";
  if (viewing !== null) return <span className={cls}>Revision {viewing}</span>;
  if (project.has_unpublished_changes) return <span className="hidden whitespace-nowrap text-warning xl:inline">Draft · unpublished changes</span>;
  if (project.latest_revision !== null) return <span className={cls}>Revision {project.latest_revision}</span>;
  return null;
}

/** The files of the shown revision (read-only list); while comparing, marked +/~/− and with the files only the base has. */
function RevisionFiles({
  projectId,
  number,
  rev,
  active,
  compare,
  diff,
}: {
  projectId: string;
  number: number;
  rev: RevisionDetail | null;
  active: string | null;
  compare: CompareTarget | null;
  diff: DiffFile[] | null;
}) {
  const { marks, removed } = markFiles(rev?.files ?? [], compare ? diff : null);
  const entry = (path: string, mark: FileMark | undefined) => (
    <li key={path} className={cn("flex h-6 items-center gap-1.5 px-3", path === active ? "bg-selected" : "hover:bg-accent")}>
      <FileMarkSymbol mark={mark} />
      <Link to={revisionPath(projectId, number, path, compare)} className="min-w-0 flex-1 truncate" title={mark === "removed" ? `${path} (not in this revision)` : path}>
        {path}
      </Link>
    </li>
  );
  return (
    <div className="max-h-[40%] flex-none overflow-y-auto border-b py-1">
      <div className="px-3 py-1 text-xs font-medium text-muted-foreground">
        <span>Files in revision {number}</span>
      </div>
      {rev === null ? (
        <div className="px-3 text-muted-foreground">Loading…</div>
      ) : (
        <ul className="m-0 list-none p-0">
          {rev.files.map((f) => entry(f.path, marks.get(f.path)))}
          {removed.map((p) => entry(p, "removed"))}
        </ul>
      )}
    </div>
  );
}

function SaveIndicator({ state, error }: { state: FileSaveState; error: string | null }) {
  const cls = "hidden whitespace-nowrap text-muted-foreground xl:inline";
  if (state === "error" && error) return <span className="min-w-0 truncate text-destructive">Save failed: {error}</span>;
  if (state === "dirty" || state === "conflict") return <span className={cls}>Unsaved changes</span>;
  if (state === "saving") return <span className={cls}>Saving…</span>;
  if (state === "saved") return <span className={cls}>Saved</span>;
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

  if (!canEdit) return <strong className="min-w-0 truncate" title={project.name}>{project.name}</strong>;
  if (!editing) {
    return (
      <button
        className="min-w-0 truncate rounded-md px-1.5 py-0.5 hover:bg-accent"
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
      <Input
        className="h-7 w-56 max-w-full"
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
      {error && <span className="text-destructive">{error}</span>}
    </>
  );
}
