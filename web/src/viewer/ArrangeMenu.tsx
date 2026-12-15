import { useEffect, useRef, useState } from "react";
import { LayoutGrid } from "lucide-react";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "../ui/IconButton";
import type { Style } from "../model";
import type { Viewer } from "./useViewer";
import { ARRANGE_STYLES, arrangeMenuState, isArrangeShortcut } from "./arrange";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const ARRANGE_SHORTCUT = isMac ? "⇧⌘L" : "Ctrl+Shift+L";

interface Props {
  viewer: Viewer;
  /** The new layout is saved with the file (an editor of the draft); false: arranged for this session only. */
  saves: boolean;
}

/** The Arrange control: lays the tables of the shown diagram out in a style, or only the selected ones. Shift+Cmd/Ctrl+L opens it. */
export function ArrangeMenu({ viewer, saves }: Props) {
  const [open, setOpen] = useState(false);
  const [selectionOnly, setSelectionOnly] = useState(false);
  const state = arrangeMenuState({ tables: viewer.tables.length, selected: viewer.selected.length, selectionOnly, saves });

  const enabledRef = useRef(state.enabled);
  enabledRef.current = state.enabled;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isArrangeShortcut(e) || e.defaultPrevented) return;
      // ⇧⌘L is the code editor's own "select all occurrences".
      if (e.target instanceof Element && e.target.closest(".cm-editor")) return;
      e.preventDefault();
      if (!enabledRef.current || document.querySelector("[role=dialog], .modal-backdrop")) return;
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const run = (style: Style) => void viewer.arrange(style, state.scope);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton label="Arrange" tip={`Arrange the tables (${ARRANGE_SHORTCUT})`} disabled={!state.enabled} aria-keyshortcuts="Control+Shift+L Meta+Shift+L">
          <LayoutGrid />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56" onCloseAutoFocus={(e) => (e.preventDefault(), viewer.leaveSearch())}>
        <DropdownMenuLabel>{state.scope === "selection" ? `Arrange ${viewer.selected.length} selected tables` : "Arrange tables"}</DropdownMenuLabel>
        {ARRANGE_STYLES.map((s) => (
          <DropdownMenuItem key={s.style} title={s.hint} onSelect={() => run(s.style)}>
            {s.label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={selectionOnly && state.canSelect}
          disabled={!state.canSelect}
          onCheckedChange={setSelectionOnly}
          onSelect={(e) => e.preventDefault()}
          title={state.canSelect ? undefined : "Select two or more tables first"}
        >
          Arrange selection only
        </DropdownMenuCheckboxItem>
        {state.hint && <p className="px-2 py-1.5 text-xs text-muted-foreground">{state.hint}</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
