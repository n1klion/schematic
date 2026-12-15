import { useCallback, useEffect, useState } from "react";
import { type ProjectSummary, listProjects } from "../api/projects";
import { type ApiToken, type CreatedToken, createToken, listTokens, revokeToken } from "../api/tokens";
import { relativeTime } from "../project/time";
import { AuthModal } from "../ui/AuthMenu";
import { ConfirmModal, ErrorText, Field, Modal, ModalActions, useAction } from "../ui/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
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
        <p className="text-sm text-muted-foreground">Loading…</p>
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
    <div className="mx-auto flex max-w-xl flex-col items-center gap-4 py-16 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">API tokens</h1>
      <p className="text-muted-foreground">Sign in to manage your API tokens.</p>
      <Button onClick={() => setOpen(true)}>Sign in</Button>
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
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">API tokens</h1>
        <Button onClick={() => setCreating(true)}>New token</Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Tokens let agents and scripts use the API as you, with only the scopes and projects you pick. Send one as{" "}
        <code className="rounded bg-code px-1 py-0.5 font-mono text-xs">Authorization: Bearer sch_…</code>. Changes made with a token show up with its name.
      </p>
      <AgentDocsHint />
      {error && <ErrorText>{error}</ErrorText>}
      {tokens === null ? (
        !error && <p className="text-sm text-muted-foreground">Loading…</p>
      ) : tokens.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <p className="text-muted-foreground">No tokens yet.</p>
        </div>
      ) : (
        <Card className="p-0">
          <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Token</TableHead>
              <TableHead>Scopes</TableHead>
              <TableHead>Projects</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>Last used</TableHead>
              <TableHead>Expires</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tokens.map((t) => {
              const status = tokenStatus(t);
              return (
                <TableRow key={t.id} className={cn(status !== "active" && "opacity-60")}>
                  <TableCell>
                    {t.name}
                    {status !== "active" && <Badge variant="secondary" className="ml-1.5">{status}</Badge>}
                  </TableCell>
                  <TableCell>
                    <code className="font-mono text-xs">{maskedToken(t.prefix)}</code>
                  </TableCell>
                  <TableCell>{scopesLabel(t.scopes)}</TableCell>
                  <TableCell className="max-w-48 truncate" title={projectsLabel(t)}>
                    {projectsLabel(t)}
                  </TableCell>
                  <TableCell className="text-muted-foreground" title={t.created_at}>
                    {relativeTime(t.created_at)}
                  </TableCell>
                  <TableCell className="text-muted-foreground" title={t.last_used_at ?? undefined}>
                    {t.last_used_at ? relativeTime(t.last_used_at) : "never"}
                  </TableCell>
                  <TableCell className="text-muted-foreground" title={t.expires_at ?? undefined}>
                    {t.expires_at ? new Date(t.expires_at).toISOString().slice(0, 10) : "never"}
                  </TableCell>
                  <TableCell>
                    {!t.revoked && (
                      <Button variant="outline" size="sm" onClick={() => setRevoking(t)}>
                        Revoke
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          </Table>
        </Card>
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
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <span>
        Give your agent{" "}
        <a href="/llms-full.txt" className="text-primary hover:underline">
          {url}
        </a>
      </span>
      <Button type="button" variant="outline" size="xs" onClick={() => void copy()}>
        {copied ? "Copied" : "Copy"}
      </Button>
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
      <div className="flex flex-col gap-3">
        <Field label="Name">
          <Input
            type="text"
            autoFocus
            required
            maxLength={MAX_NAME}
            placeholder="Claude Code"
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Field>
        <fieldset className="flex flex-col gap-2 rounded-md border border-border p-3">
          <legend className="px-1 text-sm font-medium">Scopes</legend>
          <label className={CHECK}>
            <Checkbox checked disabled /> read — see projects, files, revisions and comments
          </label>
          <label className={CHECK}>
            <Checkbox checked={form.comment || form.write} disabled={form.write} onCheckedChange={(c) => set({ comment: c === true })} />
            comment — start threads, reply, resolve
          </label>
          <label className={CHECK}>
            <Checkbox checked={form.write} onCheckedChange={(c) => set({ write: c === true })} /> write — edit files and publish revisions
            (includes comment)
          </label>
        </fieldset>
        <fieldset className="flex flex-col gap-2 rounded-md border border-border p-3">
          <legend className="px-1 text-sm font-medium">Projects</legend>
          <label className={CHECK}>
            <input type="radio" name="projects" className="accent-primary" checked={form.allProjects} onChange={() => set({ allProjects: true })} /> All my projects
          </label>
          <label className={CHECK}>
            <input type="radio" name="projects" className="accent-primary" checked={!form.allProjects} onChange={() => set({ allProjects: false })} /> Selected projects
          </label>
          {!form.allProjects && (
            <div className="flex max-h-40 flex-col gap-2 overflow-y-auto pl-6">
              {projects === null ? (
                <span className="text-sm text-muted-foreground">Loading…</span>
              ) : projects.length === 0 ? (
                <span className="text-sm text-muted-foreground">You have no projects yet.</span>
              ) : (
                projects.map((p) => (
                  <label key={p.id} className={CHECK}>
                    <Checkbox checked={form.projectIds.includes(p.id)} onCheckedChange={() => toggleProject(p.id)} /> {p.name}
                  </label>
                ))
              )}
            </div>
          )}
        </fieldset>
        <Field label="Expires">
          <Select value={form.expiry} onValueChange={(v) => set({ expiry: v as Expiry })}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EXPIRIES.map((x) => (
                <SelectItem key={x.value} value={x.value}>
                  {x.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <div className="text-sm text-muted-foreground">A token never has more access than you: it cannot manage members, share links or tokens.</div>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || problem !== null} title={problem ?? undefined}>
          Create token
        </Button>
      </ModalActions>
    </Modal>
  );
}

const CHECK = "flex items-center gap-2 text-sm font-normal";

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
      <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
        Copy the token now. <strong>You won't see it again.</strong>
      </div>
      <code className="block break-all rounded-md bg-code p-3 font-mono text-sm" data-testid="new-token">
        {token.token}
      </code>
      <div className="flex gap-2">
        <Button type="button" onClick={() => void copy("token", token.token)}>
          {copied === "token" ? "Copied" : "Copy token"}
        </Button>
      </div>
      <Field label="Use it from a shell">
        <pre className="overflow-x-auto rounded-md bg-code p-3 font-mono text-xs font-normal">{snippet}</pre>
      </Field>
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={() => void copy("snippet", snippet)}>
          {copied === "snippet" ? "Copied" : "Copy snippet"}
        </Button>
      </div>
      <ModalActions>
        <Button type="button" onClick={onClose}>
          Done
        </Button>
      </ModalActions>
    </Modal>
  );
}
