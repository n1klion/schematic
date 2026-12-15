import { memo, useMemo } from "react";
import type { Column, Index, Ref, Schema, Table } from "../model";
import { columnsText, describeFor, describeRef, refKind, tableLabel } from "../inspector/describe";
import { formatValue } from "../inspector/format";
import { ENGINE_BADGE, ENGINE_BADGE_CLASS, KIND_NAME } from "./labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const BODY = "box-border h-full w-[var(--inspector-w)] overflow-y-auto px-3 pt-2.5 pb-4";
const H2 = "mb-2 mt-0 text-[15px] font-semibold break-words";
const H3 = "mt-3.5 mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase";
const PROPS = "m-0 grid grid-cols-[max-content_1fr] gap-x-2.5 gap-y-0.5 [&_dt]:text-muted-foreground [&_dd]:m-0 [&_dd]:min-w-0 [&_dd]:break-words";
const LIST = "m-0 list-none p-0 [&>li]:py-0.5";
const MONO = "font-mono text-xs";
const MUTED = "text-muted-foreground";
const FIELD_BADGE = "h-[17px] rounded-[3px] bg-transparent px-1 py-0 text-[10px] font-semibold text-muted-foreground";

interface Props {
  schema: Schema;
  /** Selected tables (schema indices). */
  selected: number[];
  /** Selected relationship (schema ref index); shown when no table is selected. */
  selectedRef: number | null;
  /** Tables of the shown diagram: only these can be selected on the canvas. */
  available: ReadonlySet<number>;
  onSelectTable: (table: number) => void;
  /** Start a comment on a table (`column` null) or one of its columns; undefined: the user cannot comment. */
  onComment?: (table: number, column: number | null) => void;
}

export const Inspector = memo(function Inspector({ schema, selected, selectedRef, available, onSelectTable, onComment }: Props) {
  const link = (ti: number) => (
    <TableLink schema={schema} table={ti} enabled={available.has(ti)} onSelect={onSelectTable} />
  );
  if (selected.length === 0 && selectedRef !== null && schema.refs[selectedRef]) {
    return (
      <div className={BODY} data-testid="inspector">
        <RefView schema={schema} ref_={schema.refs[selectedRef]!} link={link} />
      </div>
    );
  }
  if (selected.length === 1) {
    return (
      <div className={BODY} data-testid="inspector">
        <TableView schema={schema} ti={selected[0]!} link={link} onComment={onComment} />
      </div>
    );
  }
  return (
    <div className={BODY} data-testid="inspector">
      <h2 className={H2}>{selected.length} tables selected</h2>
      <ul className={LIST}>
        {selected.map((ti) => (
          <li key={ti}>{link(ti)}</li>
        ))}
      </ul>
    </div>
  );
});

type LinkFn = (ti: number) => React.ReactNode;

function TableLink({ schema, table, enabled, onSelect }: { schema: Schema; table: number; enabled: boolean; onSelect: (t: number) => void }) {
  return (
    <button className="cursor-pointer border-0 bg-transparent p-0 text-left text-primary hover:not-disabled:underline disabled:cursor-default disabled:text-inherit" disabled={!enabled} title={enabled ? undefined : "Not in this diagram"} onClick={() => onSelect(table)}>
      {tableLabel(schema.tables[table])}
    </button>
  );
}

function TableView({ schema, ti, link, onComment }: { schema: Schema; ti: number; link: LinkFn; onComment?: Props["onComment"] }) {
  const t = schema.tables[ti];
  const lines = useMemo(() => describeFor(schema, ti), [schema, ti]);
  if (!t) return null;
  const db = schema.databases[t.database];
  const owner = t.owner ? schema.tables[t.owner[0]] : undefined;
  return (
    <>
      <h2 className={H2}>{tableLabel(t)}</h2>
      {onComment && (
        <Button variant="outline" size="xs" className="mb-2" onClick={() => onComment(ti, null)}>
          💬 Comment on table
        </Button>
      )}
      <dl className={PROPS}>
        <dt>Kind</dt>
        <dd>{KIND_NAME[t.kind]}</dd>
        {db && (
          <>
            <dt>Database</dt>
            <dd>
              {db.name} <Badge className={cn("rounded-[3px] border-0 px-1 py-0 text-[10px] leading-[15px] text-white", ENGINE_BADGE_CLASS[db.engine])}>{ENGINE_BADGE[db.engine]}</Badge>
            </dd>
          </>
        )}
        {t.schema && (
          <>
            <dt>Schema</dt>
            <dd>{t.schema}</dd>
          </>
        )}
        {t.owner && owner && (
          <>
            <dt>Embedded in</dt>
            <dd>
              {link(t.owner[0])}
              {owner.columns[t.owner[1]] ? <span className={MUTED}>.{owner.columns[t.owner[1]]!.name}</span> : null}
            </dd>
          </>
        )}
      </dl>
      {t.note && <p className="mt-2 mb-0 whitespace-pre-wrap text-muted-foreground">{t.note}</p>}

      <h3 className={H3}>Columns ({t.columns.length})</h3>
      <ul className={LIST}>
        {t.columns.map((c, i) => (
          <ColumnRow key={i} c={c} onComment={onComment && (() => onComment(ti, i))} />
        ))}
      </ul>

      {t.indexes.length > 0 && (
        <>
          <h3 className={H3}>Indexes ({t.indexes.length})</h3>
          <ul className={LIST}>
            {t.indexes.map((ix, i) => (
              <IndexRow key={i} ix={ix} />
            ))}
          </ul>
        </>
      )}

      {t.options.length > 0 && (
        <>
          <h3 className={H3}>Options</h3>
          <dl className={PROPS}>
            {t.options.map((o, i) => (
              <OptionRow key={i} k={o.key} v={formatValue(o.value)} />
            ))}
          </dl>
        </>
      )}

      {t.query && <QueryBox table={t} />}

      <h3 className={H3}>Relationships ({lines.length})</h3>
      {lines.length === 0 ? (
        <p className={MUTED}>None.</p>
      ) : (
        <ul className="m-0 list-none p-0 [&>li]:py-[3px]">
          {lines.map((l, i) => (
            <li key={i}>
              {l.before} {link(l.other)} {l.after}
              {l.via && <div className="text-xs text-muted-foreground">{l.via}</div>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function OptionRow({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k}</dt>
      <dd className={MONO}>{v}</dd>
    </>
  );
}

function QueryBox({ table }: { table: Table }) {
  return (
    <details open>
      <summary>Query</summary>
      <pre className="mt-1 mb-0 overflow-x-auto rounded-md bg-code p-2 font-mono text-xs whitespace-pre">{table.query}</pre>
    </details>
  );
}

function ColumnRow({ c, onComment }: { c: Column; onComment?: () => void }) {
  return (
    <li className="group" title={c.note ?? undefined}>
      <div className="flex flex-wrap items-baseline gap-1.5">
        <span className={c.pk ? "font-semibold" : undefined}>{c.name}</span>
        <span className="text-xs text-muted-foreground">{c.ty.text}</span>
        <span className="ml-auto inline-flex flex-wrap gap-[3px]">
          {c.pk && <Badge variant="outline" className={FIELD_BADGE}>PK</Badge>}
          {c.fk && <Badge variant="outline" className={FIELD_BADGE}>FK</Badge>}
          {c.unique && <Badge variant="outline" className={FIELD_BADGE}>UQ</Badge>}
          {c.not_null && <Badge variant="outline" className={FIELD_BADGE}>NN</Badge>}
          {c.increment && <Badge variant="outline" className={FIELD_BADGE}>AI</Badge>}
          {c.default && <Badge variant="outline" className={cn(FIELD_BADGE, "font-mono font-normal")}>= {formatValue(c.default)}</Badge>}
        </span>
        {onComment && (
          <button className="invisible cursor-pointer border-0 bg-transparent px-1 text-[11px] group-hover:visible focus-visible:visible" title={`Comment on ${c.name}`} aria-label={`Comment on ${c.name}`} onClick={onComment}>
            💬
          </button>
        )}
      </div>
      {c.note && <div className="text-xs text-muted-foreground">{c.note}</div>}
    </li>
  );
}

function IndexRow({ ix }: { ix: Index }) {
  const cols = ix.columns.map((c) => (c.order ? `${c.expr} ${c.order}` : c.expr)).join(", ");
  return (
    <li title={ix.note ?? undefined}>
      <div className="flex flex-wrap items-baseline gap-1.5">
        <span>{ix.name ?? "(unnamed)"}</span>
        <span className="text-xs text-muted-foreground">({cols})</span>
        <span className="ml-auto inline-flex flex-wrap gap-[3px]">
          {ix.pk && <Badge variant="outline" className={FIELD_BADGE}>PK</Badge>}
          {ix.unique && <Badge variant="outline" className={FIELD_BADGE}>UQ</Badge>}
          {ix.kind && <Badge variant="outline" className={FIELD_BADGE}>{ix.kind}</Badge>}
        </span>
      </div>
      {ix.note && <div className="text-xs text-muted-foreground">{ix.note}</div>}
    </li>
  );
}

function RefView({ schema, ref_, link }: { schema: Schema; ref_: Ref; link: LinkFn }) {
  const side = (e: Ref["from"]) => (
    <>
      {link(e.table)}
      {e.columns.length > 0 && <span className={MONO}>.{columnsText(schema, e)}</span>}
      {ref_.kind === "reference" && <span className={MUTED}> · {e.cardinality}</span>}
    </>
  );
  return (
    <>
      <h2 className={H2}>{ref_.name ?? (ref_.kind === "reference" ? "Relationship" : ref_.kind === "embedding" ? "Embedding" : "Lineage")}</h2>
      <p className="mt-0 mb-2.5 leading-[1.45]">{describeRef(schema, ref_, false)}</p>
      <dl className={PROPS}>
        <dt>From</dt>
        <dd>{side(ref_.from)}</dd>
        <dt>To</dt>
        <dd>{side(ref_.to)}</dd>
        <dt>Kind</dt>
        <dd>
          {refKind(ref_)}
          {ref_.optional && <span className={MUTED}> · optional</span>}
        </dd>
        {ref_.on_delete && (
          <>
            <dt>On delete</dt>
            <dd>{ref_.on_delete}</dd>
          </>
        )}
        {ref_.on_update && (
          <>
            <dt>On update</dt>
            <dd>{ref_.on_update}</dd>
          </>
        )}
        <dt>Cross-database</dt>
        <dd>{ref_.cross_database ? "yes" : "no"}</dd>
      </dl>
      {ref_.note && <p className="mt-2 mb-0 whitespace-pre-wrap text-muted-foreground">{ref_.note}</p>}
    </>
  );
}
