import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { type Project, getProject } from "../api/projects";
import { AuthModal } from "../ui/AuthMenu";
import type { Env } from "../ui/env";
import { ProposalReview } from "../proposals/ProposalReview";
import { PageShell } from "./PageShell";
import { ProjectView } from "./ProjectView";

interface Props {
  projectId: string;
  fileId: string | null;
  /** A published revision opened read-only (`/p/:id/r/:n`), instead of the draft. */
  revision: { number: number; path: string | null } | null;
  /** A proposal under review (`/p/:id/proposals/:n`): the project page shows the review instead of the draft. */
  proposal?: { number: number; path: string | null } | null;
  env: Env;
}

/** `/p/:projectId[/f/:fileId]`: loads the project (and its role) and shows the viewer. */
export function ProjectPage({ projectId, fileId, revision, proposal = null, env }: Props) {
  const { ready, user } = env.auth;
  const [project, setProject] = useState<Project | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "missing" | "error">("loading");
  const [message, setMessage] = useState("");
  const [tick, setTick] = useState(0);
  const [signIn, setSignIn] = useState(false);

  // Fetched again after sign-in or sign-out (the role may change) and on `refresh`; the old project stays shown meanwhile.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    getProject(projectId).then(
      (p) => {
        if (cancelled) return;
        setProject(p);
        setState("ok");
      },
      (e: unknown) => {
        if (cancelled) return;
        setProject(null);
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) setState("missing");
        else {
          setState("error");
          setMessage(e instanceof Error ? e.message : "Something went wrong");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, ready, user?.id, tick]);

  if (project && project.id === projectId && state === "ok") {
    if (proposal) {
      return (
        <ProposalReview
          key={`${projectId}:${proposal.number}`}
          project={project}
          number={proposal.number}
          path={proposal.path}
          env={env}
          onRefresh={() => setTick((n) => n + 1)}
        />
      );
    }
    return (
      <ProjectView
        key={projectId}
        project={project}
        fileId={fileId}
        revision={revision}
        env={env}
        onProject={setProject}
        onRefresh={() => setTick((n) => n + 1)}
      />
    );
  }
  return (
    <PageShell env={env}>
      {state === "missing" ? (
        <div className="mt-16 flex flex-col items-center gap-3">
          <p>Project not found or you don't have access.</p>
          {!user && (
            <Button onClick={() => setSignIn(true)}>Sign in</Button>
          )}
          {signIn && <AuthModal onClose={() => setSignIn(false)} onUser={(u) => { env.auth.setUser(u); setSignIn(false); }} />}
        </div>
      ) : state === "error" ? (
        <div className="mt-16 flex flex-col items-center gap-3">
          <p className="text-destructive" role="alert">
            {message}
          </p>
        </div>
      ) : (
        <p className="text-muted-foreground">Loading…</p>
      )}
    </PageShell>
  );
}
