import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { resolveShare } from "../api/projects";
import { setShareToken } from "../api/shareToken";
import { Link, navigate } from "../router";
import type { Env } from "../ui/env";
import { PageShell } from "./PageShell";

/** `/s/:token`: remembers the token for its project and goes to the project. */
export function SharePage({ token, env }: { token: string; env: Env }) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    resolveShare(token).then(
      (r) => {
        if (cancelled) return;
        setShareToken(r.project.id, token);
        navigate(`/p/${r.project.id}`, { replace: true });
      },
      (e: unknown) => {
        if (cancelled) return;
        setError(e instanceof ApiError && e.status === 404 ? "This link is invalid or has been revoked." : e instanceof Error ? e.message : "Something went wrong");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [token]);
  return (
    <PageShell env={env}>
      {error ? (
        <div className="empty">
          <p className="error" role="alert">
            {error}
          </p>
          <Link to="/">Go to the start page</Link>
        </div>
      ) : (
        <p className="muted">Opening the shared project…</p>
      )}
    </PageShell>
  );
}

export function NotFoundPage({ env }: { env: Env }) {
  return (
    <PageShell env={env}>
      <div className="empty">
        <p>Page not found.</p>
        <Link to="/">Go to the start page</Link>
      </div>
    </PageShell>
  );
}
