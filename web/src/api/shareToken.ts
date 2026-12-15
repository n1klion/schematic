// Share-link tokens remembered for this tab: project id -> token. They live in sessionStorage (a token is a
// capability, so it must not outlive the tab); an in-memory map is the fallback when storage is unavailable.

const KEY = "schematic.shareTokens";
const memory: Record<string, string> = {};

function read(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? (v as Record<string, string>) : {};
  } catch {
    return memory;
  }
}

export function getShareToken(projectId: string): string | null {
  return read()[projectId] ?? null;
}

export function setShareToken(projectId: string, token: string) {
  const all = { ...read(), [projectId]: token };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    Object.assign(memory, all);
  }
}

/** The project id of a `/api/projects/:id...` path, if it is one. */
export function projectIdOf(path: string): string | null {
  return /^\/api\/projects\/([^/?#]+)/.exec(path)?.[1] ?? null;
}
