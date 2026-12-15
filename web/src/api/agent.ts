/** Which API token made a change (the person is then the token's owner); null for a person. */
export interface AgentRef {
  token_id: string;
  /** The token's name, e.g. "Claude Code"; kept after the token is revoked. */
  name: string;
}

/**
 * How an author is written: the person's name, or "Claude Code (agent of Dev User)" when an agent acted for them.
 * `person` is null for a deleted user and gets `fallback`.
 */
export function authorLabel(person: string | null | undefined, agent: AgentRef | null | undefined, fallback = "unknown"): string {
  const who = person ?? fallback;
  return agent ? `${agent.name} (agent of ${who})` : who;
}
