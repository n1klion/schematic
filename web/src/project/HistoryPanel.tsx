import { useCallback, useEffect, useState } from "react";
import { type Revision, listRevisions } from "../api/projects";
import { type CompareTarget, Link, proposalPath, revisionPath } from "../router";
import { RevisionDiff } from "./DiffView";
import { formatSummary } from "./revisions";
import { relativeTime } from "./time";
import { AuthorName } from "../ui/AuthorName";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Note, Panel, PanelClose, PanelTitle } from "./Panel";

const PAGE = 30;

interface Props {
  projectId: string;
  /** Changes when something was published, so the list reloads. */
  refreshKey: number;
  /** The revision shown on the canvas, if any. */
  active: number | null;
  /** The comparison of the open revision; a revision opened from the list keeps it. */
  compare: CompareTarget | null;
  onClose: () => void;
}

/** The revision list (newest first, "Load more"), shown in the inspector column. */
export function HistoryPanel({ projectId, refreshKey, active, compare, onClose }: Props) {
  const [items, setItems] = useState<Revision[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const load = useCallback(
    async (before?: number) => {
      setLoading(true);
      setError(null);
      try {
        const page = await listRevisions(projectId, { before, limit: PAGE });
        setItems((old) => (before === undefined ? page : [...(old ?? []), ...page]));
        setMore(page.length === PAGE);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Something went wrong");
      } finally {
        setLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const toggle = (n: number) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(n)) next.add(n);
      return next;
    });

  return (
    <Panel
      header={
        <>
          <PanelTitle>History</PanelTitle>
          <PanelClose label="Close history" onClick={onClose} />
        </>
      }
    >
      {error && (
        <Note error role="alert">
          {error}
        </Note>
      )}
      {items?.length === 0 && <Note>Nothing published yet.</Note>}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {items?.map((r) => (
          <li key={r.number} className={cn("rounded-md border border-border p-2", r.number === active && "bg-selected")}>
            <Link to={revisionPath(projectId, r.number, null, compare)} className="flex flex-col gap-0.5 text-inherit no-underline" title="Open this revision">
              <span className="flex items-baseline justify-between gap-2">
                <strong>#{r.number}</strong>
                <span className="font-mono text-xs text-muted-foreground">{formatSummary(r.summary)}</span>
              </span>
              <span className="text-sm [overflow-wrap:anywhere]">{r.message}</span>
              <span className="text-xs text-muted-foreground">
                <AuthorName person={r.created_by?.name} agent={r.agent} /> · {relativeTime(r.created_at)}
              </span>
            </Link>
            {r.proposal && (
              <Link to={proposalPath(projectId, r.proposal.number)} className="block text-xs text-muted-foreground" title={r.proposal.title}>
                from proposal #{r.proposal.number}
              </Link>
            )}
            <Button variant="link" size="xs" className="h-auto p-0 text-muted-foreground" aria-expanded={expanded.has(r.number)} onClick={() => toggle(r.number)}>
              {expanded.has(r.number) ? "Hide changes" : "Changes"}
            </Button>
            {r.number > 1 && (
              <Link to={revisionPath(projectId, r.number, null, { kind: "previous" })} className="ml-2 text-xs text-muted-foreground hover:underline" title="Open it with its changes highlighted on the canvas">
                {" "}
                Show on canvas
              </Link>
            )}
            {expanded.has(r.number) && <RevisionDiff projectId={projectId} number={r.number} against="previous" />}
          </li>
        ))}
      </ul>
      {items === null && loading && <Note>Loading…</Note>}
      {more && (
        <Button variant="outline" size="sm" className="mx-auto" disabled={loading} onClick={() => void load(items?.[items.length - 1]?.number)}>
          {loading ? "Loading…" : "Load more"}
        </Button>
      )}
    </Panel>
  );
}
