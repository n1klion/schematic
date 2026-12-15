import { useEffect, useState } from "react";
import { type Thread, listThreads } from "../api/comments";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { Note, Panel, PanelClose, PanelTitle } from "../project/Panel";
import { relativeTime } from "../project/time";
import {
  type ListFilter,
  orphanReason,
  type Tab,
  anchorLabel,
  excerpt,
  filterThreads,
  groupThreads,
  orphanBadge,
  replyCount,
} from "./threads";

interface Props {
  projectId: string;
  refreshKey: number;
  /** The open file, to mark its group. */
  currentFileId: string | null;
  onOpen: (thread: Thread) => void;
  onClose: () => void;
}

const TABS: { tab: Tab; label: string }[] = [
  { tab: "open", label: "Open" },
  { tab: "resolved", label: "Resolved" },
  { tab: "all", label: "All" },
];

/** Every thread of the project, grouped by file and anchor, with Open / Resolved / All tabs and an orphan filter. */
export function CommentsList({ projectId, refreshKey, currentFileId, onOpen, onClose }: Props) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ListFilter>({ tab: "open", orphanedOnly: false });

  useEffect(() => {
    let cancelled = false;
    listThreads(projectId, { status: "all" }).then(
      (all) => {
        if (cancelled) return;
        setThreads(all);
        setError(null);
      },
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Something went wrong"),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, refreshKey]);

  const shown = threads ? groupThreads(filterThreads(threads, filter)) : [];
  const count = (tab: Tab) => (threads ? filterThreads(threads, { ...filter, tab }).length : 0);
  const orphans = threads?.filter((t) => t.anchor_status !== "ok").length ?? 0;

  return (
    <Panel
      header={
        <>
          <PanelTitle>Comments</PanelTitle>
          <PanelClose label="Close comments" onClick={onClose} />
        </>
      }
    >
      <Tabs value={filter.tab} onValueChange={(v) => setFilter({ ...filter, tab: v as Tab })}>
        <TabsList>
          {TABS.map(({ tab, label }) => (
            <TabsTrigger key={tab} value={tab}>
              {label} {threads && <span className="text-muted-foreground">{count(tab)}</span>}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={filter.orphanedOnly} onCheckedChange={(c) => setFilter({ ...filter, orphanedOnly: c === true })} />
        Orphaned only {threads && <span className="text-muted-foreground">({orphans})</span>}
      </label>
      {error && (
        <Note error role="alert">
          {error}
        </Note>
      )}
      {threads === null && !error && <Note>Loading…</Note>}
      {threads && shown.length === 0 && <Note>{threads.length === 0 ? "No comments yet." : "Nothing matches the filter."}</Note>}
      {shown.map((f) => (
        <section key={f.fileId ?? `path:${f.path}`} className="flex flex-col gap-1">
          <Separator />
          <h3 className="truncate text-sm font-semibold" title={f.path}>
            {f.path}
            {f.fileId === null && <span className="font-normal text-muted-foreground"> (deleted)</span>}
            {f.fileId !== null && f.fileId === currentFileId && <span className="font-normal text-muted-foreground"> (open)</span>}
          </h3>
          {f.anchors.map((a) => (
            <div key={anchorLabel(a.anchor)} className="flex flex-col">
              <div className="flex min-w-0 items-center gap-1.5 font-semibold">
                <span className="truncate font-mono text-xs" title={anchorLabel(a.anchor)}>
                  {anchorLabel(a.anchor)}
                </span>
                {orphanBadge(a.status) && (
                  <Badge className="border-transparent bg-comment px-1.5 text-white" title={orphanReason(a.status, a.anchor.column) ?? undefined}>
                    {orphanBadge(a.status)}
                  </Badge>
                )}
              </div>
              <ul className="m-0 list-none p-0">
                {a.threads.map((t) => (
                  <li key={t.id}>
                    <button
                      className="flex w-full cursor-pointer flex-col gap-0.5 border-0 border-b border-border bg-transparent px-1 py-1.5 text-left hover:bg-accent"
                      onClick={() => onOpen(t)}
                    >
                      <span className={cn("text-sm", t.resolved_at && "text-muted-foreground")}>{excerpt(t) || "(deleted)"}</span>
                      <span className="text-xs text-muted-foreground">
                        {t.resolved_at && "resolved · "}
                        {replyCount(t)} {replyCount(t) === 1 ? "reply" : "replies"} · {relativeTime(t.last_activity_at)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </Panel>
  );
}
