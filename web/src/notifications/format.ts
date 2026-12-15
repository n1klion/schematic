import { authorLabel } from "../api/agent";
import type { Notification } from "../api/notifications";
import { proposalPath } from "../router";

/** `table` or `table.column`, or null for a notification without an anchor. */
function anchorText(n: Notification): string | null {
  if (!n.anchor) return null;
  return n.anchor.column === null ? n.anchor.table : `${n.anchor.table}.${n.anchor.column}`;
}

/** The actor of a notification ("Claude Code (agent of Bob)" for an agent), with a fallback for a deleted user. */
export const actorName = (n: Notification): string => authorLabel(n.actor?.name, n.agent, "Someone");

/**
 * What happened, without the actor: "commented on shop.orders.status", "replied on …", "resolved a thread on …",
 * "published revision 3 — message".
 */
export function notificationVerb(n: Notification): string {
  const on = anchorText(n);
  switch (n.kind) {
    case "thread_created":
      return on ? `commented on ${on}` : "started a thread";
    case "reply":
      return on ? `replied on ${on}` : "replied";
    case "thread_resolved":
      return on ? `resolved a thread on ${on}` : "resolved a thread";
    case "revision_published":
      return `published revision ${n.revision_number}${n.excerpt ? ` — ${n.excerpt}` : ""}`;
    case "proposal_created":
      return `proposed #${n.proposal_number}${n.excerpt ? ` — ${n.excerpt}` : ""}`;
    case "proposal_applied":
      return `applied your proposal #${n.proposal_number}${n.excerpt ? ` — ${n.excerpt}` : ""}`;
    case "proposal_rejected":
      return `rejected your proposal #${n.proposal_number}${n.excerpt ? ` — ${n.excerpt}` : ""}`;
  }
}

/** The quoted text under the verb: the comment, but not the revision message or proposal title (part of the verb). */
export const notificationDetail = (n: Notification): string =>
  n.kind === "thread_created" || n.kind === "reply" || n.kind === "thread_resolved" ? n.excerpt : "";

/** Where a click on the notification goes: the proposal review, or the project with `?thread=` for the comment kinds. */
export function notificationPath(n: Notification): string {
  if (n.proposal_number !== null && n.kind.startsWith("proposal_")) return proposalPath(n.project.id, n.proposal_number);
  const base = `/p/${encodeURIComponent(n.project.id)}`;
  return n.thread_id ? `${base}?thread=${encodeURIComponent(n.thread_id)}` : base;
}

/** "99+" above 99, empty for zero. */
export function badgeText(count: number): string {
  if (count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}
