import { useEffect, useState } from "react";
import { type ProjectSummary, createProject, listProjects } from "../api/projects";
import { Link, navigate } from "../router";
import { relativeTime } from "../project/time";
import { AuthModal } from "../ui/AuthMenu";
import { Modal, useAction } from "../ui/Modal";
import { RoleBadge } from "../ui/RoleBadge";
import type { Env } from "../ui/env";
import { PageShell } from "./PageShell";

/** `/`: the projects list when signed in, a short welcome otherwise. */
export function HomePage({ env }: { env: Env }) {
  const { user, ready } = env.auth;
  return <PageShell env={env}>{!ready ? <p className="muted">Loading…</p> : user ? <Projects userId={user.id} /> : <Welcome env={env} />}</PageShell>;
}

function Welcome({ env }: { env: Env }) {
  const [signIn, setSignIn] = useState(false);
  return (
    <div className="welcome">
      <h1>Schematic</h1>
      <p>Database schemas as text, drawn as a diagram you can arrange, search and share.</p>
      <div className="row-actions">
        <button className="primary" onClick={() => setSignIn(true)}>
          Sign in
        </button>
        <Link to="/examples">Browse examples</Link>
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
      <div className="page-title">
        <h1>Projects</h1>
        <button className="primary" onClick={() => setCreating(true)}>
          New project
        </button>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {projects === null ? (
        !error && <p className="muted">Loading…</p>
      ) : projects.length === 0 ? (
        <div className="empty">
          <p>No projects yet.</p>
          <button className="primary" onClick={() => setCreating(true)}>
            Create your first project
          </button>
        </div>
      ) : (
        <table className="projects">
          <thead>
            <tr>
              <th>Name</th>
              <th>Description</th>
              <th>Role</th>
              <th className="num">Files</th>
              <th className="num">Members</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.id}>
                <td>
                  <Link to={`/p/${p.id}`}>{p.name}</Link>
                </td>
                <td className="muted desc">{p.description}</td>
                <td>
                  <RoleBadge role={p.role} />
                </td>
                <td className="num">{p.file_count}</td>
                <td className="num">{p.member_count}</td>
                <td className="muted" title={p.updated_at}>
                  {relativeTime(p.updated_at)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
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
      <label>
        Name
        <input type="text" autoFocus required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Description (optional)
        <input type="text" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy || name.trim() === ""}>
          Create
        </button>
      </div>
    </Modal>
  );
}
