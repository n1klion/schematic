import { authorLabel } from "../api/agent";
import type { DiffFile, FileInfo } from "../api/projects";
import { Pencil, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Link, draftPath } from "../router";
import { FILE_MARK_SYMBOL, type FileMark, markFiles } from "./compare";
import { ADDED_TEXT, CHANGED_TEXT, REMOVED_TEXT } from "./DiffView";
import { Note } from "./Panel";

const MARK_CLASS: Record<FileMark, string> = { added: ADDED_TEXT, changed: CHANGED_TEXT, removed: REMOVED_TEXT };

/** Shared look of the +/~/− column of a file row. */
export const FILE_MARK_BASE = "w-3 flex-none text-center font-mono font-bold";

/** One row of a file list. */
export const FILE_ROW = "group flex items-center gap-1.5 px-3 py-1 text-sm hover:bg-accent";

/** The +/~/− of a file while comparing (nothing for an unchanged file; keeps the column aligned). */
export function FileMarkSymbol({ mark }: { mark: FileMark | undefined }) {
  return mark ? (
    <span className={cn(FILE_MARK_BASE, MARK_CLASS[mark])} title={mark === "added" ? "added" : mark === "removed" ? "removed" : "changed"}>
      {FILE_MARK_SYMBOL[mark]}
    </span>
  ) : (
    <span className={FILE_MARK_BASE} aria-hidden />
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
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-muted-foreground uppercase">
        <span>Files</span>
        {canEdit && (
          <Button variant="outline" size="xs" onClick={onNew}>
            <Plus /> New file
          </Button>
        )}
      </div>
      {files === null ? (
        <div className="px-3 py-1">
          <Note>Loading…</Note>
        </div>
      ) : files.length === 0 ? (
        <div className="px-3 py-1">
          <Note>No files</Note>
        </div>
      ) : (
        <ul className="m-0 list-none p-0">
          {files.map((f) => (
            <li key={f.id} className={cn(FILE_ROW, f.id === activeId && "bg-selected")}>
              {changes && <FileMarkSymbol mark={marks.get(f.path)} />}
              <Link to={draftPath(projectId, f.id, changes)} className="min-w-0 flex-1 truncate" title={f.agent ? `${f.path} (updated by ${authorLabel(f.updated_by, f.agent)})` : f.path}>
                {f.path}
              </Link>
              {canEdit && (
                <span className="flex flex-none opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                  <Button variant="ghost" size="icon-xs" title="Rename" aria-label={`Rename ${f.path}`} onClick={() => onRename(f)}>
                    <Pencil />
                  </Button>
                  <Button variant="ghost" size="icon-xs" title="Delete" aria-label={`Delete ${f.path}`} onClick={() => onDelete(f)}>
                    <X />
                  </Button>
                </span>
              )}
            </li>
          ))}
          {removed.map((path) => (
            <li key={path} className={FILE_ROW}>
              <FileMarkSymbol mark="removed" />
              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={`${path} (deleted from the draft since the latest revision)`}>
                {path}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
