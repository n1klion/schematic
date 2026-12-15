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
import { Modal, useAction } from "../ui/Modal";
import { relativeTime } from "./time";

const LINK_ROLES: Role[] = ["viewer", "commenter", "editor"];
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
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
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
    <section>
      <h3>Members</h3>
      {members === null ? (
        <div className="muted">Loading…</div>
      ) : (
        <table className="members">
          <tbody>
            {members.map((m) => (
              <tr key={m.user.id}>
                <td>
                  <div>{m.user.name}</div>
                  <div className="muted">{m.user.email}</div>
                </td>
                <td>
                  {isOwner ? (
                    <select
                      value={m.role}
                      disabled={busy}
                      aria-label={`Role of ${m.user.name}`}
                      onChange={(e) => void mutate(() => setMemberRole(project.id, m.user.id, e.target.value as Role))}
                    >
                      {ROLES.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                  ) : (
                    <span className={`badge role ${m.role}`}>{m.role}</span>
                  )}
                </td>
                <td className="num">
                  {isOwner && m.user.id !== user?.id && (
                    <button type="button" className="small" disabled={busy} onClick={() => void mutate(() => removeMember(project.id, m.user.id))}>
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {isOwner && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void mutate(async () => {
              await addMember(project.id, email.trim(), role);
              setEmail("");
            });
          }}
        >
          <input type="email" required placeholder="Email of an existing user" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role">
            {ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <button type="submit" className="primary" disabled={busy || email.trim() === ""}>
            Add
          </button>
        </form>
      )}
      {me && (
        <div>
          <button
            type="button"
            className="small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await removeMember(project.id, me.user.id);
                navigate("/");
              })
            }
          >
            Leave project
          </button>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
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
    <section>
      <h3>Share links</h3>
      {links === null ? (
        <div className="muted">Loading…</div>
      ) : links.length === 0 ? (
        <div className="muted">No links yet.</div>
      ) : (
        <table className="links">
          <thead>
            <tr>
              <th>Role</th>
              <th>Created by</th>
              <th>Created</th>
              <th>Expires</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {links.map((l) => (
              <tr key={l.id} className={l.revoked ? "revoked" : ""}>
                <td>
                  <span className={`badge role ${l.role}`}>{l.role}</span>
                </td>
                <td>{l.created_by}</td>
                <td title={l.created_at}>{relativeTime(l.created_at)}</td>
                <td title={l.expires_at ?? ""}>{l.expires_at ? new Date(l.expires_at).toLocaleDateString() : "never"}</td>
                <td className="num">
                  {l.revoked ? (
                    <span className="muted">revoked</span>
                  ) : (
                    <button type="button" className="small" disabled={busy} onClick={() => void run(async () => { await revokeShareLink(project.id, l.id); await load(); })}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <select value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Link role">
          {LINK_ROLES.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <select value={days ?? ""} onChange={(e) => setDays(e.target.value ? Number(e.target.value) : undefined)} aria-label="Expiry">
          {EXPIRY.map((x) => (
            <option key={x.label} value={x.days ?? ""}>
              {x.label}
            </option>
          ))}
        </select>
        <button type="submit" className="primary" disabled={busy}>
          Create link
        </button>
      </form>
      {created && (
        <div className="created-link">
          <div className="inline-form">
            <input type="text" readOnly value={created.url} onFocus={(e) => e.target.select()} aria-label="Share link" />
            <button type="button" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <div className="muted">This is the only time the link is shown. Anyone signed out gets view-only access.</div>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
