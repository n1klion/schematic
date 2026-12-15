import { Input } from "@/components/ui/input";
import { type KeyboardEvent, useEffect, useRef } from "react";

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** Enter. */
  onEnter: () => void;
  /** Arrow keys: -1 up, 1 down. */
  onMove: (delta: number) => void;
  /** Escape with an empty box: give the focus back to the canvas. */
  onLeave: () => void;
  /** Focuses (and selects) the input whenever this number changes. */
  focusSignal: number;
}

export function Search({ value, onChange, onEnter, onMove, onLeave, focusSignal }: Props) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusSignal === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [focusSignal]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") onEnter();
    else if (e.key === "ArrowDown") onMove(1);
    else if (e.key === "ArrowUp") onMove(-1);
    else if (e.key === "Escape") {
      if (value) onChange("");
      else onLeave();
    } else return;
    e.preventDefault();
  };

  return (
    <Input
      ref={input}
      className="h-8 w-full"
      type="search"
      placeholder="Search tables and columns  ( / )"
      value={value}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      data-testid="search"
    />
  );
}
