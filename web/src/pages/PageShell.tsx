import type { ReactNode } from "react";
import { Link } from "../router";
import { AuthMenu } from "../ui/AuthMenu";
import { ThemeToggle } from "../ui/ThemeToggle";
import type { Env } from "../ui/env";

/** A plain page (no canvas): header with the brand, theme and account, then the content. */
export function PageShell({ env, children }: { env: Env; children: ReactNode }) {
  const { auth, theme } = env;
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b border-border bg-background px-4">
        <Link to="/" className="text-base font-semibold tracking-tight">
          Schematic
        </Link>
        <div className="ml-auto flex items-center gap-3">
          <ThemeToggle pref={theme.pref} onChange={theme.setPref} />
          <AuthMenu user={auth.user} onUser={auth.setUser} onSignOut={auth.signOut} />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-6">{children}</main>
    </div>
  );
}
