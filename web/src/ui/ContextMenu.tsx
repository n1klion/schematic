import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { clampMenu } from "./menuPosition";

export interface MenuItem {
  label: string;
  onClick: () => void;
}

interface Props {
  /** Viewport coordinates of the click. */
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}

/** A small in-app context menu at a point; Escape, a click elsewhere, scrolling or resizing close it. */
export function ContextMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos(clampMenu(x, y, r.width, r.height, window.innerWidth, window.innerHeight));
    ref.current!.querySelector("button")?.focus();
  }, [x, y]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const onDown = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("wheel", onClose, { passive: true });
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("wheel", onClose);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <div ref={ref} role="menu" className="fixed z-50 flex min-w-[180px] flex-col rounded-md border bg-popover p-1 text-popover-foreground shadow-md" style={pos} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it) => (
        <button
          key={it.label}
          role="menuitem"
          className="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm whitespace-nowrap outline-hidden select-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground"
          onClick={() => {
            onClose();
            it.onClick();
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}
