import { memo, useDeferredValue, useMemo, useRef, useState } from "react";
import type { Schema } from "../model";
import { tableLabel } from "../inspector/describe";
import { Search } from "./Search";
import { type SearchIndex, searchTables } from "./searchIndex";
import { ENGINE_BADGE, ENGINE_BADGE_CLASS, KIND_SHORT } from "./labels";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { buildTree, flatten } from "./tree";
import { VirtualList } from "./VirtualList";

const RESULT_CAP = 200;
const COLUMNS_SHOWN = 6;
/** Radix Select forbids empty item values: the main diagram ("") travels under this one. */
const ALL_TABLES = "__all__";

const ROW = "flex h-6 items-center gap-1.5 px-2 whitespace-nowrap cursor-pointer select-none hover:bg-accent";
const GROW = "min-w-0 flex-1 truncate";
const MUTED = "text-muted-foreground";
const KIND = "text-[11px] text-muted-foreground";
const CARET = "w-2.5 flex-none text-center text-muted-foreground";

interface Props {
  schema: Schema;
  /** Schema indices of the tables of the shown diagram. */
  tables: Uint32Array;
  index: SearchIndex;
  /** Selected tables (schema indices). */
  selected: number[];
  /** The shown diagram: "" is the main one. */
  diagram: string;
  onDiagram: (name: string) => void;
  /** A table was chosen: select it and show it. */
  onPick: (table: number) => void;
  /** The focus goes back to the canvas. */
  onLeaveSearch: () => void;
  focusSearch: number;
}

type ResultRow =
  | { kind: "table"; table: number; hit: number }
  | { kind: "column"; table: number; column: number; hit: number }
  | { kind: "more"; text: string };

export const Sidebar = memo(function Sidebar(p: Props) {
  const { schema, tables, index, selected } = p;
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const reveal = useRef(0);

  const tree = useMemo(() => buildTree(schema, tables), [schema, tables]);
  const rows = useMemo(() => flatten(tree, collapsed), [tree, collapsed]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const q = useDeferredValue(query);
  const result = useMemo(() => searchTables(index, q, tables, RESULT_CAP), [index, q, tables]);
  const resultRows = useMemo(() => {
    const out: ResultRow[] = [];
    result.hits.forEach((h, hit) => {
      out.push({ kind: "table", table: h.table, hit });
      for (const column of h.columns.slice(0, COLUMNS_SHOWN)) out.push({ kind: "column", table: h.table, column, hit });
      if (h.columns.length > COLUMNS_SHOWN) out.push({ kind: "more", text: `+${h.columns.length - COLUMNS_SHOWN} more columns` });
    });
    if (result.total > result.hits.length) out.push({ kind: "more", text: `${result.total - result.hits.length} more tables` });
    return out;
  }, [result]);

  const searching = query.trim() !== "";
  const hitCount = result.hits.length;
  const current = Math.min(active, Math.max(0, hitCount - 1));

  // Keep the tree scrolled to the (single) selected table; a new `nonce` per selection change.
  const only = selected.length === 1 ? selected[0]! : -1;
  const treeIndex = useMemo(() => rows.findIndex((r) => r.node.kind === "table" && r.node.table === only), [rows, only]);
  // Collapsing a node must not scroll, so the key changes with the selection and the tree only.
  const revealKey = useMemo(() => ({ index: treeIndex, nonce: ++reveal.current }), [only, tree]);

  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (!next.delete(key)) next.add(key);
    setCollapsed(next);
  };

  const diagrams = schema.diagrams;
  return (
    <div className="box-border flex h-full w-[var(--sidebar-w)] flex-col gap-1.5 p-2">
      {diagrams.length > 0 && (
        <Select value={p.diagram === "" ? ALL_TABLES : p.diagram} onValueChange={(v) => p.onDiagram(v === ALL_TABLES ? "" : v)}>
          <SelectTrigger size="sm" className="w-full" aria-label="Diagram">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_TABLES}>All tables</SelectItem>
            {diagrams.map((d) => (
              <SelectItem key={d.name} value={d.name}>
                {d.name} ({d.tables.length})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Search
        value={query}
        onChange={(v) => {
          setQuery(v);
          setActive(0);
        }}
        onEnter={() => {
          const hit = result.hits[current];
          if (hit) p.onPick(hit.table);
        }}
        onMove={(d) => setActive(Math.min(Math.max(0, hitCount - 1), Math.max(0, current + d)))}
        onLeave={p.onLeaveSearch}
        focusSignal={p.focusSearch}
      />
      {searching ? (
        <>
          <div className="px-1 text-muted-foreground">
            {result.total === 0 ? "No matches" : `${result.total} ${result.total === 1 ? "table" : "tables"}`}
          </div>
          <VirtualList
            count={resultRows.length}
            reveal={null}
            renderRow={(i) => {
              const r = resultRows[i]!;
              if (r.kind === "more") {
                return (
                  <div key={`m${i}`} className={cn(ROW, "cursor-default pl-6 text-muted-foreground hover:bg-transparent")}>
                    {r.text}
                  </div>
                );
              }
              const t = schema.tables[r.table]!;
              if (r.kind === "column") {
                const c = t.columns[r.column]!;
                return (
                  <div key={`c${i}`} className={cn(ROW, "pl-6 text-xs", MUTED)} onClick={() => p.onPick(r.table)}>
                    <span className={GROW}>{c.name}</span>
                    <span className="truncate text-muted-foreground">{c.ty.text}</span>
                  </div>
                );
              }
              return (
                <div
                  key={`t${i}`}
                  className={cn(ROW, selectedSet.has(r.table) && "bg-selected", r.hit === current && "shadow-[inset_2px_0_0_var(--primary)]")}
                  onClick={() => p.onPick(r.table)}
                >
                  <span className={GROW}>{tableLabel(t)}</span>
                  {KIND_SHORT[t.kind] && <span className={KIND}>{KIND_SHORT[t.kind]}</span>}
                </div>
              );
            }}
          />
        </>
      ) : (
        <VirtualList
          count={rows.length}
          reveal={revealKey}
          renderRow={(i) => {
            const { node, depth, expanded } = rows[i]!;
            const pad = { paddingLeft: 8 + depth * 14 };
            const caret = node.children.length > 0 ? (expanded ? "▾" : "▸") : "";
            if (node.kind === "table") {
              const t = schema.tables[node.table]!;
              return (
                <div
                  key={node.key}
                  className={cn(ROW, selectedSet.has(node.table) && "bg-selected")}
                  style={pad}
                  onClick={() => p.onPick(node.table)}
                >
                  <span
                    className={CARET}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (caret) toggle(node.key);
                    }}
                  >
                    {caret}
                  </span>
                  <span className={GROW}>{tableLabel(t)}</span>
                  {KIND_SHORT[t.kind] && <span className={KIND}>{KIND_SHORT[t.kind]}</span>}
                </div>
              );
            }
            return (
              <div key={node.key} className={cn(ROW, "font-semibold")} style={pad} onClick={() => toggle(node.key)}>
                <span className={CARET}>{caret}</span>
                {node.kind === "db" ? (
                  <Badge className={cn("rounded-[3px] border-0 px-1 py-0 text-[10px] leading-[15px] text-white", ENGINE_BADGE_CLASS[node.engine])}>
                    {ENGINE_BADGE[node.engine]}
                  </Badge>
                ) : (
                  <span className="size-2 flex-none rounded-[2px] bg-muted-foreground" style={node.color ? { background: node.color } : undefined} />
                )}
                <span className={GROW}>{node.label}</span>
                <span className="font-normal text-muted-foreground">{node.count}</span>
              </div>
            );
          }}
        />
      )}
    </div>
  );
});
