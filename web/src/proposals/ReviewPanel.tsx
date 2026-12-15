import { useEffect, useState } from "react";
import type { MouseEvent } from "react";
import { authorLabel } from "../api/agent";
import type { DiffFile } from "../api/projects";
import { type Proposal, getProposalDiff } from "../api/proposals";
import { DiffView } from "../project/DiffView";
import { relativeTime } from "../project/time";
import { Link, proposalPath, revisionPath } from "../router";
import { AuthorName } from "../ui/AuthorName";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Note, Panel, PanelTitle } from "../project/Panel";
import { ErrorText, Field, useAction } from "../ui/Modal";
import { StatusBadge } from "./StatusBadge";
import { CHANGE_MARK, STATUS_LABEL, conflictText } from "./format";
import { TextDiff } from "./TextDiff";

interface Props {
  projectId: string;
  proposal: Proposal;
  /** The open file's path and its texts (the saved version of the proposal and the base's). */
  path: string | null;
  texts: { base: string; next: string } | null;
  canModify: boolean;
  /** Saves the title and description. */
  onSaveDetails: (patch: { title: string; description: string }) => Promise<void>;
  /** A link to another file was clicked; the page may stop it (unsaved edits). */
  onLeave: (e: MouseEvent<HTMLAnchorElement>) => void;
}

type View = "schema" | "text";

/** The right column of a review: what the proposal is, why it conflicts, how it ended, and its changes. */
export function ReviewPanel({ projectId, proposal: p, path, texts, canModify, onSaveDetails, onLeave }: Props) {
  const [view, setView] = useState<View>("schema");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(p.title);
  const [description, setDescription] = useState(p.description);
  const { busy, error, setError, run } = useAction();

  const startEdit = () => {
    setTitle(p.title);
    setDescription(p.description);
    setError(null);
    setEditing(true);
  };
  const titleOk = title.trim() !== "" && title.trim().length <= 200;

  return (
    <Panel
      header={
        <>
          <PanelTitle className="text-base leading-snug whitespace-normal">
            <span className="text-muted-foreground">#{p.number}</span> {p.title}
          </PanelTitle>
          <StatusBadge status={p.status} className="flex-none" />
        </>
      }
    >
      <div className="text-xs text-muted-foreground">
        <AuthorName person={p.author?.name} agent={p.agent} /> · {relativeTime(p.created_at)} ·{" "}
        {p.base_revision === null ? (
          "based on the empty project"
        ) : (
          <>
            based on <Link to={revisionPath(projectId, p.base_revision)}>revision {p.base_revision}</Link>
          </>
        )}
      </div>

      {editing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!titleOk) return;
            void run(async () => {
              await onSaveDetails({ title: title.trim(), description });
              setEditing(false);
            });
          }}
        >
          <Field label="Title">
            <Input type="text" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Description">
            <Textarea rows={6} maxLength={20000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex gap-1.5">
            <Button type="submit" size="sm" disabled={busy || !titleOk}>
              Save
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <>
          {p.description.trim() !== "" && <div className="text-sm break-words whitespace-pre-wrap">{p.description}</div>}
          {canModify && (
            <Button variant="link" size="xs" className="h-auto self-start p-0 text-muted-foreground" onClick={startEdit}>
              Edit title and description
            </Button>
          )}
        </>
      )}

      {p.closed && (
        <div
          className={cn(
            "rounded-md border border-l-4 border-border px-2.5 py-2 text-sm",
            p.status === "applied" && "border-l-purple-600",
            p.status === "rejected" && "border-l-red-600",
          )}
          role="status"
        >
          <strong>
            {STATUS_LABEL[p.status]} {relativeTime(p.closed.at)}
          </strong>
          {p.closed.by && p.status !== "withdrawn" && (
            <>
              {" "}
              by {authorLabel(p.closed.by.name, p.closed.agent)}
            </>
          )}
          {p.applied_revision !== null && (
            <div>
              Published as <Link to={revisionPath(projectId, p.applied_revision)}>revision {p.applied_revision}</Link>
            </div>
          )}
          {p.status === "applied" && p.applied_revision === null && <div>Applied to the draft.</div>}
          {p.closed.reason && <div className="mt-1 break-words whitespace-pre-wrap italic">{p.closed.reason}</div>}
        </div>
      )}

      {p.conflicts.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-l-4 border-amber-700 bg-amber-500/10 px-2.5 py-2 text-sm dark:border-amber-400" role="alert">
          <strong>Conflicts with the draft</strong>
          <ul className="m-0 list-none p-0">
            {p.conflicts.map((c) => (
              <li key={c.path}>
                <Link to={proposalPath(projectId, p.number, c.path)} className="font-mono text-xs" onClick={onLeave}>
                  {c.path}
                </Link>{" "}
                <span className="text-muted-foreground">{conflictText(c.reason)}</span>
              </li>
            ))}
          </ul>
          <div className="text-muted-foreground">Applying needs an overwrite of these files.</div>
        </div>
      )}

      {path !== null && (
        <>
          <Tabs value={view} onValueChange={(v) => setView(v as View)} className="mt-2">
            <TabsList>
              <TabsTrigger value="schema">Schema changes</TabsTrigger>
              <TabsTrigger value="text">Text diff</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="truncate text-xs font-semibold" title={path}>
            {CHANGE_MARK[p.files.find((f) => f.path === path)?.change ?? "modified"]} {path}
          </div>
          {view === "schema" ? (
            <SchemaChanges projectId={projectId} number={p.number} stamp={p.updated_at} path={path} />
          ) : texts ? (
            <TextDiff oldText={texts.base} newText={texts.next} />
          ) : (
            <Note>Loading…</Note>
          )}
        </>
      )}
    </Panel>
  );
}

/** The semantic diff of the proposal against its base, for one file (reloaded when the proposal changes). */
function SchemaChanges({ projectId, number, stamp, path }: { projectId: string; number: number; stamp: string; path: string }) {
  const [state, setState] = useState<{ files: DiffFile[] } | { error: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    getProposalDiff(projectId, number, "base").then(
      (d) => !cancelled && setState(d),
      (e: unknown) => !cancelled && setState({ error: e instanceof Error ? e.message : "Something went wrong" }),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, number, stamp]);
  if (!state) return <Note>Loading…</Note>;
  if ("error" in state) return <Note error>{state.error}</Note>;
  return <DiffView files={state.files.filter((f) => f.path === path)} />;
}
