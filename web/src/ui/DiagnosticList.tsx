import type { Diagnostic } from "../model";

const CAP = 200;

/** `line:col code message`, errors first as the server sent them. */
export function DiagnosticList({ items, onPick }: { items: Diagnostic[]; onPick?: (index: number) => void }) {
  return (
    <ul className="plain diagnostics">
      {items.slice(0, CAP).map((d, i) => (
        <li key={i} className={`${d.severity}${onPick ? " clickable" : ""}`} onClick={onPick && (() => onPick(i))}>
          <span className="mono pos">
            {d.line}:{d.col}
          </span>{" "}
          <span className="mono code">{d.code}</span> {d.message}
        </li>
      ))}
      {items.length > CAP && <li className="muted">{items.length - CAP} more</li>}
    </ul>
  );
}
