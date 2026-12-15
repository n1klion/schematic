import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

export const ROW_HEIGHT = 24;
const OVERSCAN = 6;

interface Props {
  count: number;
  renderRow: (index: number) => ReactNode;
  /** Scrolls row `index` into view whenever `nonce` changes. */
  reveal?: { index: number; nonce: number } | null;
}

/** A fixed-row-height list that renders only the rows in view. */
export function VirtualList({ count, renderRow, reveal }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(400);

  useLayoutEffect(() => {
    const el = box.current!;
    const update = () => setHeight(el.clientHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el || !reveal || reveal.index < 0) return;
    const y = reveal.index * ROW_HEIGHT;
    if (y < el.scrollTop || y + ROW_HEIGHT > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, y - el.clientHeight / 2 + ROW_HEIGHT / 2);
    }
    // Only a new nonce reveals; the index is read at that moment.
  }, [reveal?.nonce]);

  const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(count, Math.ceil((top + height) / ROW_HEIGHT) + OVERSCAN);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) rows.push(renderRow(i));
  return (
    <div className="vlist" ref={box} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div style={{ height: count * ROW_HEIGHT, position: "relative" }}>
        <div style={{ position: "absolute", top: first * ROW_HEIGHT, left: 0, right: 0 }}>{rows}</div>
      </div>
    </div>
  );
}
