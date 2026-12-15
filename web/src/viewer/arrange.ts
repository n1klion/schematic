// What the Arrange menu offers, as pure functions of the viewer state.

import type { Style } from "../model";

export const ARRANGE_STYLES: { style: Style; label: string; hint: string }[] = [
  { style: "left_to_right", label: "Left to right", hint: "Referenced tables left, referencing tables right" },
  { style: "pipeline", label: "Pipeline", hint: "One flow along references; groups are stages" },
  { style: "compact", label: "Compact", hint: "As little empty space as possible" },
];

/** The fewest selected tables for which arranging only the selection makes sense. */
export const MIN_SELECTION = 2;

export interface ArrangeMenuInput {
  /** Tables of the shown diagram (0: nothing to arrange). */
  tables: number;
  /** Selected tables. */
  selected: number;
  /** The "selection only" toggle. */
  selectionOnly: boolean;
  /** The arranged positions are saved (an editor of a draft); false: arranged locally only. */
  saves: boolean;
}

export interface ArrangeMenuState {
  /** The Arrange control is usable. */
  enabled: boolean;
  /** The "selection only" toggle is usable (2+ tables selected). */
  canSelect: boolean;
  /** What a style item arranges. */
  scope: "all" | "selection";
  /** A small note under the items; null when nothing needs saying. */
  hint: string | null;
}

export function arrangeMenuState({ tables, selected, selectionOnly, saves }: ArrangeMenuInput): ArrangeMenuState {
  const canSelect = tables > 0 && selected >= MIN_SELECTION;
  return {
    enabled: tables > 0,
    canSelect,
    scope: selectionOnly && canSelect ? "selection" : "all",
    hint: saves ? null : "Read only: the new layout is not saved.",
  };
}

/** Shift+Cmd/Ctrl+L, the shortcut that opens the Arrange menu. */
export function isArrangeShortcut(e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean {
  return e.code === "KeyL" && (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey;
}
