import { useEffect, useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type ThemePref = "light" | "dark" | "system";
const KEY = "schematic.theme";
const PREFS: ThemePref[] = ["light", "dark", "system"];

function stored(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

/** The theme preference (persisted) and the effective `light` / `dark` it resolves to. */
export function useTheme(): { pref: ThemePref; setPref: (p: ThemePref) => void; effective: "light" | "dark" } {
  const [pref, setPrefState] = useState<ThemePref>(stored);
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => setSystemDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const setPref = (p: ThemePref) => {
    setPrefState(p);
    try {
      localStorage.setItem(KEY, p);
    } catch {
      // Storage may be unavailable (private mode); the preference then lasts for the session.
    }
  };
  return { pref, setPref, effective: pref === "system" ? (systemDark ? "dark" : "light") : pref };
}

export function ThemeToggle({ pref, onChange }: { pref: ThemePref; onChange: (p: ThemePref) => void }) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={pref}
      onValueChange={(v) => v && onChange(v as ThemePref)}
      aria-label="Theme"
    >
      {PREFS.map((p) => (
        <ToggleGroupItem key={p} value={p} aria-label={p[0]!.toUpperCase() + p.slice(1)} className="px-2.5 text-xs">
          {p[0]!.toUpperCase() + p.slice(1)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

const ICONS = { light: Sun, dark: Moon, system: Monitor } as const;

/** A compact theme picker: an icon button with a light / dark / system radio menu. */
export function ThemeMenu({ pref, onChange }: { pref: ThemePref; onChange: (p: ThemePref) => void }) {
  const Icon = ICONS[pref];
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Theme">
              <Icon />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Theme</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={pref} onValueChange={(v) => onChange(v as ThemePref)}>
          {PREFS.map((p) => (
            <DropdownMenuRadioItem key={p} value={p}>
              {p[0]!.toUpperCase() + p.slice(1)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
