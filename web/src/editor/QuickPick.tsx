import { useEffect, useMemo, useRef, useState } from "react";
import type { Schema } from "../model";
import { fuzzyFilter } from "./fuzzy";

interface Props {
  schema: Schema | null;
  onPick: (table: number) => void;
  onClose: () => void;
}

/** "Go to table…": a filter box over every table of the model. */
export function QuickPick({ schema, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const all = useMemo(() => {
    const out: { index: number; id: string; kind: string }[] = [];
    schema?.tables.forEach((t, index) => t.owner === null && out.push({ index, id: t.id, kind: t.kind.replace("_", " ") }));
    return out;
  }, [schema]);
  const shown = useMemo(() => fuzzyFilter(all, query, (t) => t.id), [all, query]);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (i: number) => {
    const t = shown[i];
    if (t) onPick(t.index);
  };

  return (
    <div className="quick-pick" role="dialog" aria-label="Go to table">
      <input
        ref={input}
        value={query}
        placeholder="Go to table…"
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onBlur={onClose}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, shown.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(active);
          }
        }}
      />
      <ul ref={list} className="plain">
        {shown.map((t, i) => (
          <li key={t.index} className={i === active ? "active" : undefined} onMouseDown={(e) => (e.preventDefault(), pick(i))} onMouseMove={() => setActive(i)}>
            <span className="ellipsis">{t.id}</span>
            <span className="muted">{t.kind}</span>
          </li>
        ))}
        {shown.length === 0 && <li className="muted">{schema ? "No matching tables" : "Nothing parsed yet"}</li>}
      </ul>
    </div>
  );
}
