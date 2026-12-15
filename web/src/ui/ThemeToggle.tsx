import { useEffect, useState } from "react";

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
    <div className="segmented" role="group" aria-label="Theme">
      {PREFS.map((p) => (
        <button key={p} className={p === pref ? "on" : ""} onClick={() => onChange(p)} aria-pressed={p === pref}>
          {p[0]!.toUpperCase() + p.slice(1)}
        </button>
      ))}
    </div>
  );
}
