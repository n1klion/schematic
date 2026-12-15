import { authorLabel } from "../api/agent";
import type { FileInfo } from "../api/projects";
import { Link } from "../router";

interface Props {
  projectId: string;
  files: FileInfo[] | null;
  activeId: string | null;
  canEdit: boolean;
  onNew: () => void;
  onRename: (f: FileInfo) => void;
  onDelete: (f: FileInfo) => void;
}

/** The files of a project; editors can add, rename and delete. */
export function FileList({ projectId, files, activeId, canEdit, onNew, onRename, onDelete }: Props) {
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
              <Link to={`/p/${projectId}/f/${f.id}`} className="ellipsis" title={f.agent ? `${f.path} (updated by ${authorLabel(f.updated_by, f.agent)})` : f.path}>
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
        </ul>
      )}
    </div>
  );
}
