import { authorLabel } from "../api/agent";
import type { DiffFile, FileInfo } from "../api/projects";
import { Link, draftPath } from "../router";
import { FILE_MARK_SYMBOL, type FileMark, markFiles } from "./compare";

const MARK_CLASS: Record<FileMark, string> = { added: "added", changed: "modified", removed: "deleted" };

/** The +/~/− of a file while comparing (nothing for an unchanged file; keeps the column aligned). */
export function FileMarkSymbol({ mark }: { mark: FileMark | undefined }) {
  return mark ? (
    <span className={`file-change ${MARK_CLASS[mark]}`} title={mark === "added" ? "added" : mark === "removed" ? "removed" : "changed"}>
      {FILE_MARK_SYMBOL[mark]}
    </span>
  ) : (
    <span className="file-change" aria-hidden />
  );
}

interface Props {
  projectId: string;
  files: FileInfo[] | null;
  activeId: string | null;
  canEdit: boolean;
  /** "Show unpublished changes" is on: links keep `?changes=1` and `diff` marks the files. */
  changes?: boolean;
  /** The diff of the latest revision against the draft (see `markFiles`); null: not loaded or off. */
  diff?: DiffFile[] | null;
  onNew: () => void;
  onRename: (f: FileInfo) => void;
  onDelete: (f: FileInfo) => void;
}

/** The files of a project; editors can add, rename and delete. */
export function FileList({ projectId, files, activeId, canEdit, changes = false, diff = null, onNew, onRename, onDelete }: Props) {
  const { marks, removed } = markFiles(files ?? [], changes ? diff : null, true);
  return (
    <div className="files">
      <div className="files-head">
        <span>Files</span>
        {canEdit && (
          <button className="small" onClick={onNew}>
            + New file
          </button>
        )}
      </div>
      {files === null ? (
        <div className="list-note">Loading…</div>
      ) : files.length === 0 ? (
        <div className="list-note">No files</div>
      ) : (
        <ul className="plain">
          {files.map((f) => (
            <li key={f.id} className={`file${f.id === activeId ? " active" : ""}`}>
              {changes && <FileMarkSymbol mark={marks.get(f.path)} />}
              <Link to={draftPath(projectId, f.id, changes)} className="ellipsis" title={f.agent ? `${f.path} (updated by ${authorLabel(f.updated_by, f.agent)})` : f.path}>
                {f.path}
              </Link>
              {canEdit && (
                <span className="actions">
                  <button className="icon" title="Rename" aria-label={`Rename ${f.path}`} onClick={() => onRename(f)}>
                    ✎
                  </button>
                  <button className="icon" title="Delete" aria-label={`Delete ${f.path}`} onClick={() => onDelete(f)}>
                    ✕
                  </button>
                </span>
              )}
            </li>
          ))}
          {removed.map((path) => (
            <li key={path} className="file removed-file">
              <FileMarkSymbol mark="removed" />
              <span className="ellipsis muted" title={`${path} (deleted from the draft since the latest revision)`}>
                {path}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
