import { useEffect, useState } from "react";
import { type ProjectSummary, createProject, listProjects } from "../api/projects";
import { Link, navigate } from "../router";
import { relativeTime } from "../project/time";
import { AuthModal } from "../ui/AuthMenu";
import { ErrorText, Field, Modal, ModalActions, useAction } from "../ui/Modal";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RoleBadge } from "../ui/RoleBadge";
import type { Env } from "../ui/env";
import { PageShell } from "./PageShell";

/** `/`: the projects list when signed in, a short welcome otherwise. */
export function HomePage({ env }: { env: Env }) {
  const { user, ready } = env.auth;
  return <PageShell env={env}>{!ready ? <p className="text-sm text-muted-foreground">Loading…</p> : user ? <Projects userId={user.id} /> : <Welcome env={env} />}</PageShell>;
}

function Welcome({ env }: { env: Env }) {
  const [signIn, setSignIn] = useState(false);
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-4 py-16 text-center">
      <h1 className="text-3xl font-semibold tracking-tight">Schematic</h1>
      <p className="text-muted-foreground">Database schemas as text, drawn as a diagram you can arrange, search and share.</p>
      <div className="flex items-center gap-3">
        <Button onClick={() => setSignIn(true)}>Sign in</Button>
        <Link to="/examples" className="text-sm text-primary hover:underline">
          Browse examples
        </Link>
      </div>
      {signIn && <AuthModal onClose={() => setSignIn(false)} onUser={env.auth.setUser} />}
    </div>
  );
}

function Projects({ userId }: { userId: string }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setProjects(null);
    listProjects().then(
      (p) => {
        if (cancelled) return;
        setProjects(p);
        setError(null);
      },
      (e: Error) => !cancelled && setError(e.message),
    );
    return () => {
      cancelled = true;
    };
  }, [userId]);

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
        <Button onClick={() => setCreating(true)}>New project</Button>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      {projects === null ? (
        !error && <p className="text-sm text-muted-foreground">Loading…</p>
      ) : projects.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <p className="text-muted-foreground">No projects yet.</p>
          <Button onClick={() => setCreating(true)}>Create your first project</Button>
        </div>
      ) : (
        <Card className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="text-right">Files</TableHead>
                <TableHead className="text-right">Members</TableHead>
                <TableHead>Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <Link to={`/p/${p.id}`} className="font-medium text-primary hover:underline">
                      {p.name}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-xs truncate text-muted-foreground">{p.description}</TableCell>
                  <TableCell>
                    <RoleBadge role={p.role} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{p.file_count}</TableCell>
                  <TableCell className="text-right tabular-nums">{p.member_count}</TableCell>
                  <TableCell className="text-muted-foreground" title={p.updated_at}>
                    {relativeTime(p.updated_at)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      {creating && <NewProjectModal onClose={() => setCreating(false)} />}
    </>
  );
}

function NewProjectModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal
      title="New project"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const p = await createProject(name.trim(), description.trim() || undefined);
          navigate(`/p/${p.id}`);
        });
      }}
    >
      <Field label="Name">
        <Input type="text" autoFocus required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Description (optional)">
        <Input type="text" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      {error && <ErrorText>{error}</ErrorText>}
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || name.trim() === ""}>
          Create
        </Button>
      </ModalActions>
    </Modal>
  );
}
