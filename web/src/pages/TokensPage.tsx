import { useCallback, useEffect, useState } from "react";
import { type ProjectSummary, listProjects } from "../api/projects";
import { type ApiToken, type CreatedToken, createToken, listTokens, revokeToken } from "../api/tokens";
import { relativeTime } from "../project/time";
import { AuthModal } from "../ui/AuthMenu";
import { ConfirmModal, Modal, useAction } from "../ui/Modal";
import type { Env } from "../ui/env";
import {
  EXPIRIES,
  type Expiry,
  MAX_NAME,
  type TokenForm,
  emptyForm,
  maskedToken,
  projectsLabel,
  scopesLabel,
  tokenRequest,
  tokenSnippet,
  tokenStatus,
  validateTokenForm,
} from "../settings/tokenForm";
import { PageShell } from "./PageShell";

/** `/settings/tokens`: personal API tokens for agents and scripts. */
export function TokensPage({ env }: { env: Env }) {
  const { user, ready } = env.auth;
  return (
    <PageShell env={env}>
      {!ready ? (
        <p className="muted">Loading…</p>
      ) : user ? (
        <Tokens userId={user.id} />
      ) : (
        <SignInPrompt env={env} />
      )}
    </PageShell>
  );
}

function SignInPrompt({ env }: { env: Env }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="welcome">
      <h1>API tokens</h1>
      <p>Sign in to manage your API tokens.</p>
      <button className="primary" onClick={() => setOpen(true)}>
        Sign in
      </button>
      {open && <AuthModal onClose={() => setOpen(false)} onUser={env.auth.setUser} />}
    </div>
  );
}

function Tokens({ userId }: { userId: string }) {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);

  const load = useCallback(async () => {
    try {
      setTokens(await listTokens());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, userId]);

  return (
    <>
      <div className="page-title">
        <h1>API tokens</h1>
        <button className="primary" onClick={() => setCreating(true)}>
          New token
        </button>
      </div>
      <p className="muted">
        Tokens let agents and scripts use the API as you, with only the scopes and projects you pick. Send one as{" "}
        <code>Authorization: Bearer sch_…</code>. Changes made with a token show up with its name.
      </p>
      <AgentDocsHint />
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {tokens === null ? (
        !error && <p className="muted">Loading…</p>
      ) : tokens.length === 0 ? (
        <div className="empty">
          <p>No tokens yet.</p>
        </div>
      ) : (
        <table className="tokens">
          <thead>
            <tr>
              <th>Name</th>
              <th>Token</th>
              <th>Scopes</th>
              <th>Projects</th>
              <th>Created</th>
              <th>Last used</th>
              <th>Expires</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => {
              const status = tokenStatus(t);
              return (
                <tr key={t.id} className={status === "active" ? "" : "revoked"}>
                  <td>
                    {t.name}
                    {status !== "active" && <span className="badge"> {status}</span>}
                  </td>
                  <td>
                    <code>{maskedToken(t.prefix)}</code>
                  </td>
                  <td>{scopesLabel(t.scopes)}</td>
                  <td className="projects-cell" title={projectsLabel(t)}>
                    {projectsLabel(t)}
                  </td>
                  <td className="muted" title={t.created_at}>
                    {relativeTime(t.created_at)}
                  </td>
                  <td className="muted" title={t.last_used_at ?? undefined}>
                    {t.last_used_at ? relativeTime(t.last_used_at) : "never"}
                  </td>
                  <td className="muted" title={t.expires_at ?? undefined}>
                    {t.expires_at ? new Date(t.expires_at).toISOString().slice(0, 10) : "never"}
                  </td>
                  <td>{!t.revoked && <button onClick={() => setRevoking(t)}>Revoke</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {creating && (
        <NewTokenModal
          onClose={() => setCreating(false)}
          onCreated={() => void load()}
        />
      )}
      {revoking && (
        <ConfirmModal
          title="Revoke token"
          message={
            <>
              Revoke <strong>{revoking.name}</strong> ({maskedToken(revoking.prefix)})? Anything using it stops working at once. Its past
              changes keep the name.
            </>
          }
          confirmLabel="Revoke"
          onConfirm={async () => {
            await revokeToken(revoking.id);
            await load();
          }}
          onClose={() => setRevoking(null)}
        />
      )}
    </>
  );
}

/** Where an agent reads how to use the API: one self-contained document served by this server. */
function AgentDocsHint() {
  const [copied, setCopied] = useState(false);
  const url = `${location.origin}/llms-full.txt`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <p className="muted agent-hint">
      Give your agent <a href="/llms-full.txt">{url}</a>
      <button type="button" onClick={() => void copy()}>
        {copied ? "Copied" : "Copy"}
      </button>
    </p>
  );
}

function NewTokenModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState<TokenForm>(emptyForm);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    let cancelled = false;
    listProjects().then(
      (p) => !cancelled && setProjects(p),
      () => !cancelled && setProjects([]),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (created) return <CreatedModal token={created} onClose={onClose} />;

  const set = (patch: Partial<TokenForm>) => setForm((f) => ({ ...f, ...patch }));
  const problem = validateTokenForm(form);
  const toggleProject = (id: string) =>
    set({ projectIds: form.projectIds.includes(id) ? form.projectIds.filter((p) => p !== id) : [...form.projectIds, id] });

  return (
    <Modal
      title="New API token"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        if (problem) return;
        void run(async () => {
          setCreated(await createToken(tokenRequest(form)));
          onCreated();
        });
      }}
    >
      <div className="token-form">
        <label>
          Name
          <input
            type="text"
            autoFocus
            required
            maxLength={MAX_NAME}
            placeholder="Claude Code"
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <fieldset>
          <legend>Scopes</legend>
          <label className="check">
            <input type="checkbox" checked disabled /> read — see projects, files, revisions and comments
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.comment || form.write}
              disabled={form.write}
              onChange={(e) => set({ comment: e.target.checked })}
            />{" "}
            comment — start threads, reply, resolve
          </label>
          <label className="check">
            <input type="checkbox" checked={form.write} onChange={(e) => set({ write: e.target.checked })} /> write — edit files and publish
            revisions (includes comment)
          </label>
        </fieldset>
        <fieldset>
          <legend>Projects</legend>
          <label className="check">
            <input type="radio" name="projects" checked={form.allProjects} onChange={() => set({ allProjects: true })} /> All my projects
          </label>
          <label className="check">
            <input type="radio" name="projects" checked={!form.allProjects} onChange={() => set({ allProjects: false })} /> Selected projects
          </label>
          {!form.allProjects && (
            <div className="project-picks">
              {projects === null ? (
                <span className="muted">Loading…</span>
              ) : projects.length === 0 ? (
                <span className="muted">You have no projects yet.</span>
              ) : (
                projects.map((p) => (
                  <label key={p.id} className="check">
                    <input type="checkbox" checked={form.projectIds.includes(p.id)} onChange={() => toggleProject(p.id)} /> {p.name}
                  </label>
                ))
              )}
            </div>
          )}
        </fieldset>
        <label>
          Expires
          <select value={form.expiry} onChange={(e) => set({ expiry: e.target.value as Expiry })}>
            {EXPIRIES.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        <div className="muted">A token never has more access than you: it cannot manage members, share links or tokens.</div>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy || problem !== null} title={problem ?? undefined}>
          Create token
        </button>
      </div>
    </Modal>
  );
}

function CreatedModal({ token, onClose }: { token: CreatedToken; onClose: () => void }) {
  const [copied, setCopied] = useState<"token" | "snippet" | null>(null);
  const snippet = tokenSnippet(token.token, location.origin);
  const copy = async (what: "token" | "snippet", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setCopied(null);
    }
  };
  return (
    <Modal title="Token created" onClose={onClose} size="wide" persistent>
      <div className="token-warning">
        Copy the token now. <strong>You won't see it again.</strong>
      </div>
      <code className="token-secret" data-testid="new-token">
        {token.token}
      </code>
      <div className="row-actions">
        <button type="button" className="primary" onClick={() => void copy("token", token.token)}>
          {copied === "token" ? "Copied" : "Copy token"}
        </button>
      </div>
      <label>
        Use it from a shell
        <pre className="token-snippet">{snippet}</pre>
      </label>
      <div className="row-actions">
        <button type="button" onClick={() => void copy("snippet", snippet)}>
          {copied === "snippet" ? "Copied" : "Copy snippet"}
        </button>
      </div>
      <div className="modal-actions">
        <button type="button" className="primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
