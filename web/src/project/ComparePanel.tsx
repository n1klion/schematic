import { useState } from "react";
import type { DiffFile } from "../api/projects";
import { TextDiff } from "../proposals/TextDiff";
import type { CompareTarget } from "../router";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DiffView } from "./DiffView";
import { Note, Panel, PanelClose, PanelTitle } from "./Panel";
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
    <Panel
      header={
        <>
          <PanelTitle>{compareTitle(target, viewing)}</PanelTitle>
          <PanelClose label="Hide the changes" title="Hide the changes and show the inspector" onClick={onClose} />
        </>
      }
    >
      <div className="text-sm text-muted-foreground">{compareHint(target, viewing)}</div>
      <Tabs value={view} onValueChange={(v) => setView(v as View)}>
        <TabsList>
          <TabsTrigger value="schema">Schema changes</TabsTrigger>
          <TabsTrigger value="text" disabled={path === null}>
            Text diff
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {view === "schema" ? (
        diff.error ? (
          <Note error>{diff.error}</Note>
        ) : diff.files ? (
          <DiffView files={diff.files} />
        ) : (
          <Note>Loading…</Note>
        )
      ) : texts ? (
        <>
          <div className="truncate text-xs font-semibold" title={path ?? ""}>
            {path}
          </div>
          <TextDiff oldText={texts.base} newText={texts.next} />
        </>
      ) : (
        <Note>Loading…</Note>
      )}
    </Panel>
  );
}
