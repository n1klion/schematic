import { memo, useMemo } from "react";
import type { Column, Index, Ref, Schema, Table } from "../model";
import { columnsText, describeFor, describeRef, refKind, tableLabel } from "../inspector/describe";
import { formatValue } from "../inspector/format";
import { ENGINE_BADGE, KIND_NAME } from "./labels";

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
      <div className="inspector-body" data-testid="inspector">
        <RefView schema={schema} ref_={schema.refs[selectedRef]!} link={link} />
      </div>
    );
  }
  if (selected.length === 1) {
    return (
      <div className="inspector-body" data-testid="inspector">
        <TableView schema={schema} ti={selected[0]!} link={link} onComment={onComment} />
      </div>
    );
  }
  return (
    <div className="inspector-body" data-testid="inspector">
      <h2>{selected.length} tables selected</h2>
      <ul className="plain">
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
    <button className="link" disabled={!enabled} title={enabled ? undefined : "Not in this diagram"} onClick={() => onSelect(table)}>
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
      <h2>{tableLabel(t)}</h2>
      {onComment && (
        <button className="small comment-table" onClick={() => onComment(ti, null)}>
          💬 Comment on table
        </button>
      )}
      <dl className="props">
        <dt>Kind</dt>
        <dd>{KIND_NAME[t.kind]}</dd>
        {db && (
          <>
            <dt>Database</dt>
            <dd>
              {db.name} <span className={`badge engine ${db.engine}`}>{ENGINE_BADGE[db.engine]}</span>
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
              {owner.columns[t.owner[1]] ? <span className="muted">.{owner.columns[t.owner[1]]!.name}</span> : null}
            </dd>
          </>
        )}
      </dl>
      {t.note && <p className="note">{t.note}</p>}

      <h3>Columns ({t.columns.length})</h3>
      <ul className="plain columns">
        {t.columns.map((c, i) => (
          <ColumnRow key={i} c={c} onComment={onComment && (() => onComment(ti, i))} />
        ))}
      </ul>

      {t.indexes.length > 0 && (
        <>
          <h3>Indexes ({t.indexes.length})</h3>
          <ul className="plain">
            {t.indexes.map((ix, i) => (
              <IndexRow key={i} ix={ix} />
            ))}
          </ul>
        </>
      )}

      {t.options.length > 0 && (
        <>
          <h3>Options</h3>
          <dl className="props">
            {t.options.map((o, i) => (
              <OptionRow key={i} k={o.key} v={formatValue(o.value)} />
            ))}
          </dl>
        </>
      )}

      {t.query && <QueryBox table={t} />}

      <h3>Relationships ({lines.length})</h3>
      {lines.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <ul className="plain rels">
          {lines.map((l, i) => (
            <li key={i}>
              {l.before} {link(l.other)} {l.after}
              {l.via && <div className="muted via">{l.via}</div>}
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
      <dd className="mono">{v}</dd>
    </>
  );
}

function QueryBox({ table }: { table: Table }) {
  return (
    <details className="query" open>
      <summary>Query</summary>
      <pre>{table.query}</pre>
    </details>
  );
}

function ColumnRow({ c, onComment }: { c: Column; onComment?: () => void }) {
  return (
    <li className="column" title={c.note ?? undefined}>
      <div className="line">
        <span className={c.pk ? "name pk" : "name"}>{c.name}</span>
        <span className="type">{c.ty.text}</span>
        <span className="badges">
          {c.pk && <span className="badge">PK</span>}
          {c.fk && <span className="badge">FK</span>}
          {c.unique && <span className="badge">UQ</span>}
          {c.not_null && <span className="badge">NN</span>}
          {c.increment && <span className="badge">AI</span>}
          {c.default && <span className="badge default">= {formatValue(c.default)}</span>}
        </span>
        {onComment && (
          <button className="icon col-comment" title={`Comment on ${c.name}`} aria-label={`Comment on ${c.name}`} onClick={onComment}>
            💬
          </button>
        )}
      </div>
      {c.note && <div className="muted col-note">{c.note}</div>}
    </li>
  );
}

function IndexRow({ ix }: { ix: Index }) {
  const cols = ix.columns.map((c) => (c.order ? `${c.expr} ${c.order}` : c.expr)).join(", ");
  return (
    <li className="column" title={ix.note ?? undefined}>
      <div className="line">
        <span className="name">{ix.name ?? "(unnamed)"}</span>
        <span className="type">({cols})</span>
        <span className="badges">
          {ix.pk && <span className="badge">PK</span>}
          {ix.unique && <span className="badge">UQ</span>}
          {ix.kind && <span className="badge">{ix.kind}</span>}
        </span>
      </div>
      {ix.note && <div className="muted col-note">{ix.note}</div>}
    </li>
  );
}

function RefView({ schema, ref_, link }: { schema: Schema; ref_: Ref; link: LinkFn }) {
  const side = (e: Ref["from"]) => (
    <>
      {link(e.table)}
      {e.columns.length > 0 && <span className="mono">.{columnsText(schema, e)}</span>}
      {ref_.kind === "reference" && <span className="muted"> · {e.cardinality}</span>}
    </>
  );
  return (
    <>
      <h2>{ref_.name ?? (ref_.kind === "reference" ? "Relationship" : ref_.kind === "embedding" ? "Embedding" : "Lineage")}</h2>
      <p className="sentence">{describeRef(schema, ref_, false)}</p>
      <dl className="props">
        <dt>From</dt>
        <dd>{side(ref_.from)}</dd>
        <dt>To</dt>
        <dd>{side(ref_.to)}</dd>
        <dt>Kind</dt>
        <dd>
          {refKind(ref_)}
          {ref_.optional && <span className="muted"> · optional</span>}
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
      {ref_.note && <p className="note">{ref_.note}</p>}
    </>
  );
}
