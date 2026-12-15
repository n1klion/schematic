import type { AgentRef } from "../api/agent";
import { authorLabel } from "../api/agent";
import { Badge } from "@/components/ui/badge";

/** An author: the person, or "Claude Code (agent of Dev User)" with a small "agent" badge for an API token. */
export function AuthorName({ person, agent, fallback }: { person: string | null | undefined; agent: AgentRef | null | undefined; fallback?: string }) {
  return (
    <>
      <strong>{authorLabel(person, agent, fallback)}</strong>
      {agent && (
        <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px] uppercase" title="Made with an API token">
          agent
        </Badge>
      )}
    </>
  );
}
