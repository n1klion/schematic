// The sidebar tree: databases -> groups -> tables, with embedded documents nested under their owner collection.

import type { Engine, Schema } from "../model";

export type TreeNode =
  | { kind: "db"; key: string; label: string; engine: Engine; count: number; children: TreeNode[] }
  | { kind: "group"; key: string; label: string; color: string | null; count: number; children: TreeNode[] }
  | { kind: "table"; key: string; table: number; children: TreeNode[] };

/** A visible line of the tree. */
export interface Row {
  node: TreeNode;
  depth: number;
  expanded: boolean;
}

/** The tree of the given tables (schema indices; a diagram's). Tables outside a group follow the groups. */
export function buildTree(schema: Schema, tables: ArrayLike<number>): TreeNode[] {
  const inDiagram = new Set<number>();
  for (let i = 0; i < tables.length; i++) inDiagram.add(tables[i]!);
  // Embeds nested under their owner when the owner is in the diagram too.
  const embeds = new Map<number, number[]>();
  const nested = new Set<number>();
  for (const ti of [...inDiagram].sort((a, b) => a - b)) {
    const owner = schema.tables[ti]?.owner?.[0];
    if (owner === undefined || owner === ti || !inDiagram.has(owner)) continue;
    nested.add(ti);
    const list = embeds.get(owner);
    if (list) list.push(ti);
    else embeds.set(owner, [ti]);
  }
  const seen = new Set<number>();
  const tableNode = (ti: number): TreeNode => {
    seen.add(ti);
    const children = (embeds.get(ti) ?? []).filter((c) => !seen.has(c)).map(tableNode);
    return { kind: "table", key: `t:${ti}`, table: ti, children };
  };
  const countOf = (nodes: TreeNode[]): number => nodes.reduce((n, c) => n + (c.kind === "table" ? 1 + countOf(c.children) : c.count), 0);

  // The first group that lists a table owns it.
  const groupOf = new Map<number, number>();
  schema.groups.forEach((g, gi) => {
    for (const t of g.tables) if (inDiagram.has(t) && !groupOf.has(t)) groupOf.set(t, gi);
  });
  const top = [...inDiagram].filter((t) => !nested.has(t)).sort((a, b) => a - b);
  const out: TreeNode[] = [];
  schema.databases.forEach((db, di) => {
    const mine = top.filter((t) => schema.tables[t]?.database === di);
    if (mine.length === 0) return;
    const mineSet = new Set(mine);
    const children: TreeNode[] = [];
    schema.groups.forEach((g, gi) => {
      const members = g.tables.filter((t) => mineSet.has(t) && groupOf.get(t) === gi);
      if (members.length === 0) return;
      const kids = members.map(tableNode);
      children.push({ kind: "group", key: `g:${di}:${gi}`, label: g.name, color: g.color, count: countOf(kids), children: kids });
    });
    for (const t of mine) if (!groupOf.has(t)) children.push(tableNode(t));
    out.push({ kind: "db", key: `d:${di}`, label: db.name, engine: db.engine, count: countOf(children), children });
  });
  return out;
}

/** The visible rows: children of collapsed nodes are skipped. */
export function flatten(nodes: TreeNode[], collapsed: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const walk = (list: TreeNode[], depth: number) => {
    for (const node of list) {
      const expanded = node.children.length > 0 && !collapsed.has(node.key);
      rows.push({ node, depth, expanded });
      if (expanded) walk(node.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return rows;
}
