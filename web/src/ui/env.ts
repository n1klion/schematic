import type { Auth } from "./AuthMenu";
import type { useTheme } from "./ThemeToggle";

/** App-wide state shared with every page. */
export interface Env {
  auth: Auth;
  theme: ReturnType<typeof useTheme>;
}
