import type { AgentRef } from "../api/agent";
import { authorLabel } from "../api/agent";

/** An author: the person, or "Claude Code (agent of Dev User)" with a small "agent" badge for an API token. */
export function AuthorName({ person, agent, fallback }: { person: string | null | undefined; agent: AgentRef | null | undefined; fallback?: string }) {
  return (
    <>
      <strong>{authorLabel(person, agent, fallback)}</strong>
      {agent && (
        <span className="badge agent" title="Made with an API token">
          agent
        </span>
      )}
    </>
  );
}
