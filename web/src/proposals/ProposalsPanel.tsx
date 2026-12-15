import { useCallback, useEffect, useRef, useState } from "react";
import { type ProposalFilter, type ProposalItem, listProposals } from "../api/proposals";
import { Link, proposalPath } from "../router";
import { AuthorName } from "../ui/AuthorName";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Note, Panel, PanelClose, PanelTitle } from "../project/Panel";
import { ConflictBadge, StatusBadge } from "./StatusBadge";
import { relativeTime } from "../project/time";
import { filesSummary } from "./format";

const PAGE = 30;

interface Props {
  projectId: string;
  /** Changes when proposals changed (a socket event), so the list reloads. */
  refreshKey: number;
  onClose: () => void;
}

/** The proposals of a project (Open / Closed, newest first, "Load more"), shown in the right column. */
export function ProposalsPanel({ projectId, refreshKey, onClose }: Props) {
  const [filter, setFilter] = useState<Exclude<ProposalFilter, "all">>("open");
  const [items, setItems] = useState<ProposalItem[] | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const seq = useRef(0);
  const load = useCallback(
    async (before?: number) => {
      const mine = ++seq.current;
      setLoading(true);
      setError(null);
      try {
        const page = await listProposals(projectId, { status: filter, before, limit: PAGE });
        if (mine !== seq.current) return; // another filter or a newer load took over
        setItems((old) => (before === undefined ? page : [...(old ?? []), ...page]));
        setMore(page.length === PAGE);
      } catch (e) {
        if (mine === seq.current) setError(e instanceof Error ? e.message : "Something went wrong");
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [projectId, filter],
  );

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <Panel
      header={
        <>
          <PanelTitle>Proposals</PanelTitle>
          <PanelClose label="Close proposals" onClick={onClose} />
        </>
      }
    >
      <Tabs
        value={filter}
        onValueChange={(f) => {
          setItems(null);
          setFilter(f as typeof filter);
        }}
      >
        <TabsList>
          <TabsTrigger value="open">Open</TabsTrigger>
          <TabsTrigger value="closed">Closed</TabsTrigger>
        </TabsList>
      </Tabs>
      {error && (
        <Note error role="alert">
          {error}
        </Note>
      )}
      {items?.length === 0 && <Note>{filter === "open" ? "No open proposals." : "No closed proposals."}</Note>}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {items?.map((p) => (
          <li key={p.number} className="rounded-md border border-border p-2">
            <Link to={proposalPath(projectId, p.number)} className="flex flex-col gap-0.5 text-inherit no-underline" title="Review this proposal">
              <span className="flex items-baseline justify-between gap-2">
                <strong>
                  #{p.number} {p.title}
                </strong>
                <span className="font-mono text-xs whitespace-nowrap text-muted-foreground">{filesSummary(p.files)}</span>
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <AuthorName person={p.author?.name} agent={p.agent} /> · {relativeTime(p.created_at)}
                {p.status !== "open" && <StatusBadge status={p.status} />}
                {p.conflicts && <ConflictBadge title="The draft changed after the base revision of this proposal">conflicts</ConflictBadge>}
              </span>
            </Link>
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
