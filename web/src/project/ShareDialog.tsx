import { useCallback, useEffect, useState } from "react";
import {
  type CreatedShareLink,
  type Member,
  type Project,
  ROLES,
  type Role,
  type ShareLink,
  addMember,
  createShareLink,
  listMembers,
  listShareLinks,
  removeMember,
  revokeShareLink,
  setMemberRole,
} from "../api/projects";
import type { User } from "../api/auth";
import { navigate } from "../router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorText, Modal, ModalActions, useAction } from "../ui/Modal";
import { RoleBadge } from "../ui/RoleBadge";
import { relativeTime } from "./time";

const LINK_ROLES: Role[] = ["viewer", "commenter", "editor"];
/** Radix Select has no empty item value: "never" stands for "no expiry". */
const NEVER = "never";
const EXPIRY: { label: string; days: number | undefined }[] = [
  { label: "Never expires", days: undefined },
  { label: "1 day", days: 1 },
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
];

interface Props {
  project: Project;
  user: User | null;
  onClose: () => void;
  /** The caller's own role or the member list changed. */
  onChanged: () => void;
}

/** Members and share links of a project. */
export function ShareDialog({ project, user, onClose, onChanged }: Props) {
  return (
    <Modal title={`Share "${project.name}"`} size="wide" onClose={onClose}>
      <Members project={project} user={user} onChanged={onChanged} />
      <ShareLinks project={project} />
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
      </ModalActions>
    </Modal>
  );
}

function Members({ project, user, onChanged }: { project: Project; user: User | null; onChanged: () => void }) {
  const isOwner = project.role === "owner";
  const [members, setMembers] = useState<Member[] | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const { busy, error, setError, run } = useAction();

  const load = useCallback(async () => setMembers(await listMembers(project.id)), [project.id]);
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load, setError]);

  const mutate = (fn: () => Promise<unknown>) =>
    run(async () => {
      await fn();
      await load();
      onChanged();
    });

  const me = members?.find((m) => m.user.id === user?.id);
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Members</h3>
      {members === null ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : (
        <Table>
          <TableBody>
            {members.map((m) => (
              <TableRow key={m.user.id}>
                <TableCell>
                  <div>{m.user.name}</div>
                  <div className="text-xs text-muted-foreground">{m.user.email}</div>
                </TableCell>
                <TableCell>
                  {isOwner ? (
                    <Select value={m.role} disabled={busy} onValueChange={(v) => void mutate(() => setMemberRole(project.id, m.user.id, v as Role))}>
                      <SelectTrigger size="sm" aria-label={`Role of ${m.user.name}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ROLES.map((r) => (
                          <SelectItem key={r} value={r}>
                            {r}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <RoleBadge role={m.role} />
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {isOwner && m.user.id !== user?.id && (
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void mutate(() => removeMember(project.id, m.user.id))}>
                      Remove
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {isOwner && (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void mutate(async () => {
              await addMember(project.id, email.trim(), role);
              setEmail("");
            });
          }}
        >
          <Input type="email" required placeholder="Email of an existing user" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Select value={role} onValueChange={(v) => setRole(v as Role)}>
            <SelectTrigger aria-label="Role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="submit" disabled={busy || email.trim() === ""}>
            Add
          </Button>
        </form>
      )}
      {me && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await removeMember(project.id, me.user.id);
                navigate("/");
              })
            }
          >
            Leave project
          </Button>
        </div>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </section>
  );
}

function ShareLinks({ project }: { project: Project }) {
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [role, setRole] = useState<Role>("viewer");
  const [days, setDays] = useState<number | undefined>(undefined);
  const [created, setCreated] = useState<{ link: CreatedShareLink; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, error, setError, run } = useAction();

  const load = useCallback(async () => setLinks(await listShareLinks(project.id)), [project.id]);
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load, setError]);

  const create = () =>
    run(async () => {
      const link = await createShareLink(project.id, role, days);
      setCreated({ link, url: location.origin + link.url_path });
      setCopied(false);
      await load();
    });

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
    } catch {
      setError("Cannot copy; select the link and copy it by hand.");
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Share links</h3>
      {links === null ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : links.length === 0 ? (
        <div className="text-sm text-muted-foreground">No links yet.</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Role</TableHead>
              <TableHead>Created by</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>Expires</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {links.map((l) => (
              <TableRow key={l.id} className={l.revoked ? "opacity-60" : ""}>
                <TableCell>
                  <RoleBadge role={l.role} />
                </TableCell>
                <TableCell>{l.created_by}</TableCell>
                <TableCell title={l.created_at}>{relativeTime(l.created_at)}</TableCell>
                <TableCell title={l.expires_at ?? ""}>{l.expires_at ? new Date(l.expires_at).toLocaleDateString() : "never"}</TableCell>
                <TableCell className="text-right">
                  {l.revoked ? (
                    <span className="text-muted-foreground">revoked</span>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await revokeShareLink(project.id, l.id);
                          await load();
                        })
                      }
                    >
                      Revoke
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Select value={role} onValueChange={(v) => setRole(v as Role)}>
          <SelectTrigger aria-label="Link role">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LINK_ROLES.map((r) => (
              <SelectItem key={r} value={r}>
                {r}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={days === undefined ? NEVER : String(days)} onValueChange={(v) => setDays(v === NEVER ? undefined : Number(v))}>
          <SelectTrigger aria-label="Expiry">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EXPIRY.map((x) => (
              <SelectItem key={x.label} value={x.days === undefined ? NEVER : String(x.days)}>
                {x.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" disabled={busy}>
          Create link
        </Button>
      </form>
      {created && (
        <div className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/40 p-2">
          <div className="flex items-center gap-2">
            <Input type="text" readOnly value={created.url} onFocus={(e) => e.target.select()} aria-label="Share link" />
            <Button type="button" variant="outline" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <div className="text-sm text-muted-foreground">This is the only time the link is shown. Anyone signed out gets view-only access.</div>
        </div>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </section>
  );
}
