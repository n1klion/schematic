import type { ReactNode } from "react";
import { Link } from "../router";
import { AuthMenu } from "../ui/AuthMenu";
import { ThemeToggle } from "../ui/ThemeToggle";
import type { Env } from "../ui/env";

/** A plain page (no canvas): header with the brand, theme and account, then the content. */
export function PageShell({ env, children }: { env: Env; children: ReactNode }) {
  const { auth, theme } = env;
  return (
    <div className="page">
      <header>
        <Link to="/" className="brand">
          <strong>Schematic</strong>
        </Link>
        <ThemeToggle pref={theme.pref} onChange={theme.setPref} />
        <AuthMenu user={auth.user} onUser={auth.setUser} onSignOut={auth.signOut} />
      </header>
      <div className="page-body">{children}</div>
    </div>
  );
}
