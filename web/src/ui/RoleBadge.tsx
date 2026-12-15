import type { Role } from "../api/projects";
import { Badge } from "@/components/ui/badge";

const VARIANT = { owner: "default", editor: "secondary", viewer: "outline" } as const;

export function RoleBadge({ role }: { role: Role }) {
  return <Badge variant={(VARIANT as Record<string, "default" | "secondary" | "outline">)[role] ?? "secondary"}>{role}</Badge>;
}
