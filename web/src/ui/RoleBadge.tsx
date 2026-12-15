import type { Role } from "../api/projects";

export function RoleBadge({ role }: { role: Role }) {
  return <span className={`badge role ${role}`}>{role}</span>;
}
