import { useCallback, useEffect, useRef, useState } from "react";
import { Undo2 } from "lucide-react";
import type { MouseEvent } from "react";
import { ApiError } from "../api/client";
import { atLeast, type Project } from "../api/projects";
import {
  type Proposal,
  type ProposalFileContent,
  applyProposal,
  getProposal,
  getProposalFile,
  rejectProposal,
  updateProposal,
  withdrawProposal,
} from "../api/proposals";
import { type EditorDoc, useEditorPane } from "../editor/useEditorPane";
import { useRealtime, useRealtimeConnected } from "../realtime/hooks";
import { Link, isPlainClick, navigate, proposalPath, proposalsListPath } from "../router";
import { AuthMenu } from "../ui/AuthMenu";
import { DiagnosticList } from "../ui/DiagnosticList";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ADDED_TEXT, CHANGED_TEXT, REMOVED_TEXT } from "../project/DiffView";
import { FILE_MARK_BASE, FILE_ROW } from "../project/FileList";
import { Note } from "../project/Panel";
import { ConfirmModal } from "../ui/Modal";
import { RoleBadge } from "../ui/RoleBadge";
import { ThemeToggle } from "../ui/ThemeToggle";
import type { Env } from "../ui/env";
import { parseSchema, useViewer } from "../viewer/useViewer";
import { DiffLegend } from "../viewer/DiffLegend";
import { ViewerShell } from "../viewer/ViewerShell";
import { type ApplyMode, ApplyModal, RejectModal } from "./ActionModals";
import { CHANGE_MARK, canModify, hasFile } from "./format";
import { ReviewPanel } from "./ReviewPanel";
import { ConflictBadge, StatusBadge } from "./StatusBadge";

type Dialog =
  | { kind: "apply"; mode: ApplyMode }
  | { kind: "reject" }
  | { kind: "withdraw" }
  | { kind: "revert"; path: string }
  | { kind: "discard"; to: string };

type SaveState = "idle" | "saving" | "saved" | "error";

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

interface Props {
  project: Project;
  number: number;
  /** The open file of the proposal (null: the first one). */
  path: string | null;
  env: Env;
  /** Re-fetch the project (applying changes the draft and may publish). */
  onRefresh: () => void;
}

/**
 * Review of one proposal (`/p/:id/proposals/:n[/f/<path>]`): the proposal's version of the open file on the canvas
 * with the visual diff against its base, the text and schema diffs, editing (author or editor) and the actions.
 */
export function ProposalReview({ project, number, path, env, onRefresh }: Props) {
  const { user } = env.auth;
  const pid = project.id;
  const mayEdit = atLeast(project.role, "editor");
  const mayComment = atLeast(project.role, "commenter");

  const [proposal, setProposal] = useState<Proposal | null>(null);
  const proposalRef = useRef<Proposal | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [fileTick, setFileTick] = useState(0);
  const [file, setFile] = useState<ProposalFileContent | null>(null);
  /** The text of the open file as the server has it (after the last save). */
  const [savedText, setSavedText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [dirty, setDirtyState] = useState(false);
  const dirtyRef = useRef(false);
  const setDirty = (v: boolean) => {
    dirtyRef.current = v;
    setDirtyState(v);
  };
  const getText = useRef<(() => string) | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const [doc, setDoc] = useState<EditorDoc | null>(null);
  const docSeq = useRef(0);
  const lastPath = useRef<string | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;

  const viewer = useViewer(env.theme.effective);
  const { open: openInViewer, clear: clearViewer, setCompare, setSidebarOpen, schema } = viewer;

  const adopt = useCallback((p: Proposal) => {
    proposalRef.current = p;
    setProposal(p);
  }, []);

  const isAuthor = !!user && proposal?.author?.id === user.id;
  const modifiable = proposal !== null && canModify(proposal, user?.id ?? null, mayEdit, mayComment);
  const editable = modifiable && file?.change !== "deleted";
  const open = proposal?.status === "open";

  const save = async () => {
    const get = getText.current;
    const p = path;
    if (!get || p === null || !editable || !dirtyRef.current) return;
    let text: string;
    try {
      text = get();
    } catch {
      return; // the editor is gone
    }
    setSaveState("saving");
    setSaveError(null);
    try {
      adopt(await updateProposal(pid, number, { files: [{ path: p, text }] }));
      if (pathRef.current !== p) return;
      setSavedText(text);
      setSaveState("saved");
      try {
        if (getText.current?.() === text) setDirty(false);
      } catch {
        // the editor is gone
      }
    } catch (e) {
      setSaveState("error");
      setSaveError(errorMessage(e));
    }
  };

  const editor = useEditorPane({
    viewer,
    theme: env.theme.effective,
    doc,
    readOnly: !editable,
    onEdit: (get) => {
      getText.current = get;
      setDirty(true);
      setSaveState("idle");
    },
    onSave: () => void save(),
  });

  // The proposal itself; again after a socket event. Changed by somebody else meanwhile: the open file is reloaded
  // too, unless this tab has unsaved edits.
  useEffect(() => {
    let cancelled = false;
    getProposal(pid, number).then(
      (p) => {
        if (cancelled) return;
        const prev = proposalRef.current;
        adopt(p);
        setLoadError(null);
        if (prev && prev.updated_at !== p.updated_at && !dirtyRef.current) setFileTick((n) => n + 1);
      },
      (e: unknown) => {
        if (cancelled) return;
        setLoadError(e instanceof ApiError && e.status === 404 ? "Proposal not found." : errorMessage(e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [pid, number, tick, user?.id, adopt]);

  const live = useRealtimeConnected();
  useRealtime("project_changed", (m) => {
    if (m.project_id === pid && (m.what === "proposals" || m.what === "files")) setTick((n) => n + 1);
  });
  const wasLive = useRef(live);
  useEffect(() => {
    if (live && !wasLive.current) setTick((n) => n + 1);
    wasLive.current = live;
  }, [live]);

  // No (or a reverted) file in the URL: the first file of the proposal.
  useEffect(() => {
    if (!proposal) return;
    const first = proposal.files[0];
    if (first && (path === null || !hasFile(proposal, path))) navigate(proposalPath(pid, number, first.path), { replace: true });
  }, [proposal, path, pid, number]);

  // The proposal's version of the open file on the canvas, compared with the base's.
  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    setLoading(true);
    setFileError(null);
    (async () => {
      const f = await getProposalFile(pid, number, path);
      if (cancelled) return;
      const base = f.change === "added" ? null : await parseSchema(f.base_text);
      if (cancelled) return;
      setCompare({ schema: base, layout: f.base_layout });
      getText.current = null;
      setDirty(false);
      setSaveState("idle");
      setSaveError(null);
      setFile(f);
      setSavedText(f.text);
      setDoc({ key: `p${number}:${path}:${++docSeq.current}`, text: f.text });
      const keep = lastPath.current === path;
      lastPath.current = path;
      await openInViewer(f.text, f.layout, { keepView: keep });
    })()
      .catch((e: unknown) => {
        if (cancelled) return;
        setFileError(e instanceof ApiError && e.status === 404 ? "The proposal does not change this file." : errorMessage(e));
        setFile(null);
        setDoc(null);
        clearViewer();
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [pid, number, path, fileTick, user?.id, openInViewer, clearViewer, setCompare]);

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  /** A link to another file or page: with unsaved edits, ask first. */
  const onLeave = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!dirtyRef.current || !isPlainClick(e)) return;
    e.preventDefault();
    setDialog({ kind: "discard", to: e.currentTarget.getAttribute("href") ?? "/" });
  };

  const apply = async (body: { mode: ApplyMode; message?: string; overwrite?: boolean }) => {
    adopt(await applyProposal(pid, number, body));
    setDirty(false);
    onRefresh();
  };
  const reject = async (reason: string) => {
    adopt(await rejectProposal(pid, number, reason === "" ? undefined : reason));
    setDirty(false);
  };
  const withdraw = async () => {
    adopt(await withdrawProposal(pid, number));
    setDirty(false);
  };
  const saveDetails = async (patch: { title: string; description: string }) => {
    adopt(await updateProposal(pid, number, patch));
  };
  const revert = async (p: string) => {
    const next = await updateProposal(pid, number, { files: [{ path: p, revert: true }] });
    adopt(next);
    if (p === path) {
      setDirty(false);
      const first = next.files[0];
      if (first) navigate(proposalPath(pid, number, first.path), { replace: true });
    }
  };

  const diagnostics = schema?.diagnostics ?? [];
  const shownError = loadError ?? fileError ?? viewer.error;
  const counts = proposal ? proposal.files : [];

  return (
    <ViewerShell
      viewer={viewer}
      className="review"
      header={
        <>
          <Link to={proposalsListPath(pid)} className="text-sm text-muted-foreground hover:text-foreground" title="Back to the project" onClick={onLeave}>
            ← {project.name}
          </Link>
          <strong className="truncate">Proposal #{number}</strong>
          <RoleBadge role={project.role} />
          {proposal && <StatusBadge status={proposal.status} />}
          {schema && (
            <Button
              variant="link"
              size="sm"
              className="text-muted-foreground"
              title="Show diagnostics"
              onClick={() => {
                setSidebarOpen(true);
                setDiagOpen((o) => !o);
              }}
            >
              {diagnostics.length} {diagnostics.length === 1 ? "diagnostic" : "diagnostics"}
            </Button>
          )}
          {editable && <SaveText state={saveState} error={saveError} dirty={dirty} />}
          {shownError && <span className="truncate text-sm text-destructive">{shownError}</span>}
          <span className="flex-1" />
          {doc && (
            <Button
              variant="outline"
              size="sm"
              aria-pressed={editor.open}
              title={`${editor.open ? "Hide" : "Show"} the source${editable ? "" : " (read only)"}`}
              onClick={editor.toggle}
            >
              {editable ? "Edit" : "Source"}
            </Button>
          )}
          {editable && (
            <Button variant={dirty ? "default" : "outline"} size="sm" disabled={!dirty || saveState === "saving"} onClick={() => void save()} title="Save this file of the proposal (Ctrl/Cmd+S)">
              Save
            </Button>
          )}
          {open && mayEdit && (
            <>
              <Button variant="outline" size="sm" title="Put the proposed files into the draft" onClick={() => setDialog({ kind: "apply", mode: "draft" })}>
                Apply to draft
              </Button>
              <Button size="sm" title="Apply and publish a revision" onClick={() => setDialog({ kind: "apply", mode: "publish" })}>
                Apply &amp; publish
              </Button>
              <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "reject" })}>
                Reject
              </Button>
            </>
          )}
          {open && isAuthor && (
            <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "withdraw" })} title="Close the proposal without applying it">
              Withdraw
            </Button>
          )}
          <ThemeToggle pref={env.theme.pref} onChange={env.theme.setPref} />
          <AuthMenu user={user} onUser={env.auth.setUser} onSignOut={env.auth.signOut} />
        </>
      }
      sidebarTop={
        <ReviewFiles
          projectId={pid}
          proposal={proposal}
          active={path}
          canRevert={modifiable && counts.length > 1}
          onLeave={onLeave}
          onRevert={(p) => setDialog({ kind: "revert", path: p })}
        />
      }
      panel={
        proposal ? (
          <ReviewPanel
            projectId={pid}
            proposal={proposal}
            path={path}
            texts={file && savedText !== null ? { base: file.base_text, next: savedText } : null}
            canModify={modifiable}
            onSaveDetails={saveDetails}
            onLeave={onLeave}
          />
        ) : (
          <div className="w-(--inspector-w) p-3">
            <Note error={!!loadError}>{loadError ?? "Loading…"}</Note>
          </div>
        )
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
          {viewer.marks && <DiffLegend marks={viewer.marks} theme={env.theme.effective} />}
          {loading && !schema && <div className="canvas-note">Loading…</div>}
        </>
      }
    >
      {proposal && dialog?.kind === "apply" && <ApplyModal proposal={proposal} mode={dialog.mode} onApply={apply} onClose={() => setDialog(null)} />}
      {dialog?.kind === "reject" && <RejectModal onReject={reject} onClose={() => setDialog(null)} />}
      {dialog?.kind === "withdraw" && (
        <ConfirmModal
          title="Withdraw proposal"
          message="Withdrawing closes the proposal without applying it. Nobody can reopen it; submit a new one instead."
          confirmLabel="Withdraw"
          onClose={() => setDialog(null)}
          onConfirm={withdraw}
        />
      )}
      {dialog?.kind === "revert" && (
        <ConfirmModal
          title="Revert file"
          message={
            <>
              Drop the proposal's change of <strong>{dialog.path}</strong>? The file stays as it is in the draft, and unsaved edits of it are lost.
            </>
          }
          confirmLabel="Revert"
          onClose={() => setDialog(null)}
          onConfirm={() => revert(dialog.path)}
        />
      )}
      {dialog?.kind === "discard" && (
        <ConfirmModal
          title="Unsaved changes"
          message="You have unsaved edits of this file. Leave and discard them?"
          confirmLabel="Discard and leave"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            setDirty(false);
            navigate(dialog.to);
          }}
        />
      )}
    </ViewerShell>
  );
}

function SaveText({ state, error, dirty }: { state: SaveState; error: string | null; dirty: boolean }) {
  if (state === "error" && error) return <span className="truncate text-sm text-destructive">Save failed: {error}</span>;
  if (state === "saving") return <span className="text-xs whitespace-nowrap text-muted-foreground">Saving…</span>;
  if (dirty) return <span className="text-xs whitespace-nowrap text-muted-foreground">Unsaved changes</span>;
  if (state === "saved") return <span className="text-xs whitespace-nowrap text-muted-foreground">Saved</span>;
  return null;
}

/** The files the proposal changes (added, modified, deleted); an editor can revert one. */
function ReviewFiles({
  projectId,
  proposal,
  active,
  canRevert,
  onLeave,
  onRevert,
}: {
  projectId: string;
  proposal: Proposal | null;
  active: string | null;
  canRevert: boolean;
  onLeave: (e: MouseEvent<HTMLAnchorElement>) => void;
  onRevert: (path: string) => void;
}) {
  return (
    <div className="flex flex-col">
      <div className="px-3 py-2 text-xs font-semibold text-muted-foreground uppercase">
        <span>Files in the proposal</span>
      </div>
      {proposal === null ? (
        <div className="px-3 py-1">
          <Note>Loading…</Note>
        </div>
      ) : (
        <ul className="m-0 list-none p-0">
          {proposal.files.map((f) => (
            <li key={f.path} className={cn(FILE_ROW, f.path === active && "bg-selected")}>
              <span className={cn(FILE_MARK_BASE, f.change === "added" ? ADDED_TEXT : f.change === "deleted" ? REMOVED_TEXT : CHANGED_TEXT)} title={f.change}>
                {CHANGE_MARK[f.change]}
              </span>
              <Link to={proposalPath(projectId, proposal.number, f.path)} className="min-w-0 flex-1 truncate" title={f.path} onClick={onLeave}>
                {f.path}
              </Link>
              {proposal.conflicts.some((c) => c.path === f.path) && (
                <ConflictBadge title="The draft changed this file after the base revision">conflict</ConflictBadge>
              )}
              {canRevert && (
                <span className="flex flex-none opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                  <Button variant="ghost" size="icon-xs" title="Revert this file's change" aria-label={`Revert ${f.path}`} onClick={() => onRevert(f.path)}>
                    <Undo2 />
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
