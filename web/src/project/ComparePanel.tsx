import { useState } from "react";
import type { DiffFile } from "../api/projects";
import { TextDiff } from "../proposals/TextDiff";
import type { CompareTarget } from "../router";
import { DiffView } from "./DiffView";
import { compareHint, compareTitle } from "./compare";

interface Props {
  viewing: number;
  target: CompareTarget;
  /** The open file's path, and its text on both sides (null while loading; the base's is "" for a file the base lacks). */
  path: string | null;
  texts: { base: string; next: string } | null;
  diff: { files: DiffFile[] | null; error: string | null };
  onClose: () => void;
}

type View = "schema" | "text";

/** The right column while a revision is compared: the semantic changes (all files) and the text diff of the open file. */
export function ComparePanel({ viewing, target, path, texts, diff, onClose }: Props) {
  const [view, setView] = useState<View>("schema");
  return (
    <div className="inspector-body history review-panel">
      <div className="history-head">
        <h2>{compareTitle(target, viewing)}</h2>
        <button className="icon" title="Hide the changes and show the inspector" aria-label="Hide the changes" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="muted">{compareHint(target, viewing)}</div>
      <div className="segmented-tabs review-tabs" role="tablist">
        <button role="tab" aria-selected={view === "schema"} className={view === "schema" ? "active" : ""} onClick={() => setView("schema")}>
          Schema changes
        </button>
        <button role="tab" aria-selected={view === "text"} className={view === "text" ? "active" : ""} onClick={() => setView("text")} disabled={path === null}>
          Text diff
        </button>
      </div>
      {view === "schema" ? (
        diff.error ? (
          <div className="error list-note">{diff.error}</div>
        ) : diff.files ? (
          <DiffView files={diff.files} />
        ) : (
          <div className="list-note">Loading…</div>
        )
      ) : texts ? (
        <>
          <div className="diff-path ellipsis" title={path ?? ""}>
            {path}
          </div>
          <TextDiff oldText={texts.base} newText={texts.next} />
        </>
      ) : (
        <div className="list-note">Loading…</div>
      )}
    </div>
  );
}
