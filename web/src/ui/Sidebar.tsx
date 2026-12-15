import { memo, useDeferredValue, useMemo, useRef, useState } from "react";
import type { Schema } from "../model";
import { tableLabel } from "../inspector/describe";
import { Search } from "./Search";
import { type SearchIndex, searchTables } from "./searchIndex";
import { ENGINE_BADGE, KIND_SHORT } from "./labels";
import { buildTree, flatten } from "./tree";
import { VirtualList } from "./VirtualList";

const RESULT_CAP = 200;
const COLUMNS_SHOWN = 6;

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
    <div className="sidebar-body">
      {diagrams.length > 0 && (
        <select className="diagram-select" value={p.diagram} onChange={(e) => p.onDiagram(e.target.value)} aria-label="Diagram">
          <option value="">All tables</option>
          {diagrams.map((d) => (
            <option key={d.name} value={d.name}>
              {d.name} ({d.tables.length})
            </option>
          ))}
        </select>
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
          <div className="list-note">
            {result.total === 0 ? "No matches" : `${result.total} ${result.total === 1 ? "table" : "tables"}`}
          </div>
          <VirtualList
            count={resultRows.length}
            reveal={null}
            renderRow={(i) => {
              const r = resultRows[i]!;
              if (r.kind === "more") {
                return (
                  <div key={`m${i}`} className="row more">
                    {r.text}
                  </div>
                );
              }
              const t = schema.tables[r.table]!;
              if (r.kind === "column") {
                const c = t.columns[r.column]!;
                return (
                  <div key={`c${i}`} className="row column" onClick={() => p.onPick(r.table)}>
                    <span className="grow ellipsis">{c.name}</span>
                    <span className="muted ellipsis">{c.ty.text}</span>
                  </div>
                );
              }
              const cls = ["row", "table", selectedSet.has(r.table) ? "selected" : "", r.hit === current ? "active" : ""];
              return (
                <div key={`t${i}`} className={cls.join(" ")} onClick={() => p.onPick(r.table)}>
                  <span className="grow ellipsis">{tableLabel(t)}</span>
                  {KIND_SHORT[t.kind] && <span className="kind">{KIND_SHORT[t.kind]}</span>}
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
                  className={`row table${selectedSet.has(node.table) ? " selected" : ""}`}
                  style={pad}
                  onClick={() => p.onPick(node.table)}
                >
                  <span
                    className="caret"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (caret) toggle(node.key);
                    }}
                  >
                    {caret}
                  </span>
                  <span className="grow ellipsis">{tableLabel(t)}</span>
                  {KIND_SHORT[t.kind] && <span className="kind">{KIND_SHORT[t.kind]}</span>}
                </div>
              );
            }
            return (
              <div key={node.key} className={`row ${node.kind}`} style={pad} onClick={() => toggle(node.key)}>
                <span className="caret">{caret}</span>
                {node.kind === "db" ? (
                  <span className={`badge engine ${node.engine}`}>{ENGINE_BADGE[node.engine]}</span>
                ) : (
                  <span className="swatch" style={node.color ? { background: node.color } : undefined} />
                )}
                <span className="grow ellipsis">{node.label}</span>
                <span className="muted">{node.count}</span>
              </div>
            );
          }}
        />
      )}
    </div>
  );
});
