import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import {
  type FileFull,
  type FileInfo,
  type Project,
  type Role,
  atLeast,
  createFile,
  deleteFile,
  getFile,
  joinShare,
  listFiles,
  listMembers,
  renameFile,
  resolveShare,
  saveFile,
  updateProject,
} from "../api/projects";
import { getShareToken } from "../api/shareToken";
import type { Diagnostic } from "../model";
import { EditTextModal } from "../project/EditTextModal";
import { FileList } from "../project/FileList";
import { type LayoutSaver, type SaveState, createLayoutSaver } from "../project/layoutSaver";
import { validatePath } from "../project/paths";
import { ShareDialog } from "../project/ShareDialog";
import { Link, navigate } from "../router";
import { AuthMenu } from "../ui/AuthMenu";
import { DiagnosticList } from "../ui/DiagnosticList";
import { ConfirmModal, TextPromptModal } from "../ui/Modal";
import { RoleBadge } from "../ui/RoleBadge";
import { ThemeToggle } from "../ui/ThemeToggle";
import type { Env } from "../ui/env";
import { useViewer } from "../viewer/useViewer";
import { ViewerShell } from "../viewer/ViewerShell";

/** The open file: its version (bumped by every save) and the layout saver bound to it. */
interface FileCtx {
  file: FileFull;
  ver: { v: number };
  saver: LayoutSaver;
  text: string;
}

type Dialog = { kind: "share" } | { kind: "edit" } | { kind: "new" } | { kind: "rename"; file: FileInfo } | { kind: "delete"; file: FileInfo };

interface Props {
  project: Project;
  fileId: string | null;
  env: Env;
  onProject: (p: Project) => void;
  /** Re-fetch the project (its role may have changed). */
  onRefresh: () => void;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

export function ProjectView({ project, fileId, env, onProject, onRefresh }: Props) {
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
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [files, setFiles] = useState<FileInfo[] | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);

  // Viewers and commenters can move tables, but nothing is saved.
  const viewer = useViewer(env.theme.effective, (json) => {
    if (canEditRef.current && !conflictRef.current) cur.current?.saver.schedule(json);
  });
  const { open: openInViewer, clear: clearViewer, setSidebarOpen } = viewer;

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
    if (fileId || !files) return;
    const first = files[0];
    if (first) navigate(`/p/${pid}/f/${first.id}`, { replace: true });
    else {
      cur.current = null;
      clearViewer();
    }
  }, [fileId, files, pid, clearViewer]);

  /** Makes `f` the open file: a saver for its layout, then the canvas. */
  const install = useCallback(
    async (f: FileFull, keepView: boolean) => {
      const ver = { v: f.version };
      const ctx: FileCtx = { file: f, ver, text: f.text, saver: null as unknown as LayoutSaver };
      ctx.saver = createLayoutSaver({
        save: async (layout) => {
          const r = await saveFile(pid, f.id, { layout, base_version: ver.v });
          ver.v = r.version;
        },
        onState: (s, err) => {
          if (cur.current !== ctx) return;
          setSaveState(s);
          if (s !== "error") return setSaveError(null);
          if (err instanceof ApiError && err.status === 409) setConflict(true);
          else setSaveError(errorMessage(err));
        },
      });
      cur.current = ctx;
      setConflict(false);
      setSaveState("idle");
      setSaveError(null);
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

  // A last layout save as the page goes away; `keepalive` lets the request outlive it.
  useEffect(() => {
    const onHide = () => {
      const c = cur.current;
      const layout = c?.saver.takePending();
      if (c && layout != null && canEditRef.current && !conflictRef.current) {
        saveFile(pid, c.file.id, { layout, base_version: c.ver.v }, { keepalive: true }).catch(() => {});
      }
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [pid]);

  const reload = async () => {
    const c = cur.current;
    if (!c) return;
    c.saver.cancel();
    try {
      const f = await getFile(pid, c.file.id);
      await install(f, true);
      refreshFiles().catch(() => {});
    } catch (e) {
      setFileError(errorMessage(e));
    }
  };

  /** Saves new text (after pending layout saves, so the version is current) and re-renders with the same layout. */
  const saveText = async (text: string): Promise<Diagnostic[]> => {
    const c = cur.current;
    if (!c) throw new Error("No file is open");
    await c.saver.flush();
    if (conflictRef.current) throw new Error("This file was changed elsewhere. Reload it first.");
    try {
      const r = await saveFile(pid, c.file.id, { text, base_version: c.ver.v });
      c.ver.v = r.version;
      c.text = text;
      const layout = await viewer.currentLayout();
      void viewer.open(text, layout, { keepView: true });
      return r.diagnostics ?? [];
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      throw e;
    }
  };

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

  const { schema } = viewer;
  const diagnostics = schema?.diagnostics ?? [];
  const activeId = fileId ?? files?.[0]?.id ?? null;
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
          {canEdit && <SaveIndicator state={saveState} error={saveError} />}
          {viewer.selected.length > 0 && <span data-testid="selection">{viewer.selected.length} selected</span>}
          {shownError && <span className="error ellipsis">{shownError}</span>}
          <span className="grow" />
          {joinRole && (
            <button className="primary" onClick={() => void join()}>
              Join project
            </button>
          )}
          {canEdit && schema && <button onClick={() => setDialog({ kind: "edit" })}>Edit text</button>}
          {canEdit && <button onClick={() => setDialog({ kind: "share" })}>Share</button>}
          <ThemeToggle pref={env.theme.pref} onChange={env.theme.setPref} />
          <AuthMenu user={user} onUser={env.auth.setUser} onSignOut={env.auth.signOut} />
        </>
      }
      sidebarTop={
        <FileList
          projectId={pid}
          files={files}
          activeId={activeId}
          canEdit={canEdit}
          onNew={() => setDialog({ kind: "new" })}
          onRename={(file) => setDialog({ kind: "rename", file })}
          onDelete={(file) => setDialog({ kind: "delete", file })}
        />
      }
      sidebarBottom={
        diagOpen && diagnostics.length > 0 ? (
          <div className="diag-panel">
            <DiagnosticList items={diagnostics} />
          </div>
        ) : null
      }
      overlay={
        <>
          {conflict && (
            <div className="banner" role="alert">
              <span>This file was changed elsewhere.</span>
              <button onClick={() => void reload()}>Reload</button>
            </div>
          )}
          {files && files.length === 0 && !fileId && <div className="canvas-note">This project has no files{canEdit ? " yet." : "."}</div>}
          {loading && !schema && <div className="canvas-note">Loading…</div>}
        </>
      }
    >
      {dialog?.kind === "share" && (
        <ShareDialog project={project} user={user} onClose={() => setDialog(null)} onChanged={onRefresh} />
      )}
      {dialog?.kind === "edit" && cur.current && (
        <EditTextModal initial={cur.current.text} onSave={saveText} onClose={() => setDialog(null)} />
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

function SaveIndicator({ state, error }: { state: SaveState; error: string | null }) {
  if (state === "error" && error) return <span className="error ellipsis">Save failed: {error}</span>;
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
