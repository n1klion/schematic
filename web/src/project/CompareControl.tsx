import { useEffect, useState } from "react";
import { type Revision, listRevisions } from "../api/projects";
import { type CompareTarget, compareParam } from "../router";
import { effectiveTarget } from "./compare";

interface Props {
  projectId: string;
  /** The revision on the canvas. */
  viewing: number;
  /** The comparison in the URL (as parsed; may be unusable for this revision), null: off. */
  target: CompareTarget | null;
  onChange: (t: CompareTarget | null) => void;
}

const parseValue = (v: string): CompareTarget => (v === "prev" ? { kind: "previous" } : v === "draft" ? { kind: "draft" } : { kind: "revision", number: Number(v) });

/** "Compare" checkbox and base select of the revision banner. Turning it on compares with the previous revision. */
export function CompareControl({ projectId, viewing, target, onChange }: Props) {
  const [revisions, setRevisions] = useState<Revision[]>([]);
  useEffect(() => {
    let cancelled = false;
    listRevisions(projectId, { limit: 200 }).then(
      (r) => !cancelled && setRevisions(r),
      () => {}, // the select then offers the previous revision and the draft only
    );
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const active = effectiveTarget(target, viewing);
  const hasPrevious = viewing > 1;
  const value = active ? compareParam(active) : "";
  const others = revisions.filter((r) => r.number !== viewing);
  // a revision of the URL that the list (newest 200) does not contain
  const extra = active?.kind === "revision" && !others.some((r) => r.number === active.number) ? active.number : null;

  return (
    <span className="compare-control">
      <label>
        <input
          type="checkbox"
          checked={active !== null}
          onChange={(e) => onChange(e.target.checked ? (hasPrevious ? { kind: "previous" } : { kind: "draft" }) : null)}
        />{" "}
        Compare
      </label>
      {active && (
        <select aria-label="Compare with" value={value} onChange={(e) => onChange(parseValue(e.target.value))}>
          {hasPrevious && <option value="prev">Previous revision (r{viewing - 1})</option>}
          <option value="draft">Draft</option>
          {extra !== null && <option value={String(extra)}>Revision {extra}</option>}
          {others.map((r) => (
            <option key={r.number} value={String(r.number)}>
              Revision {r.number}
            </option>
          ))}
        </select>
      )}
    </span>
  );
}
