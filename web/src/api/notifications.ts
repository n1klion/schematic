// Typed calls of the notifications API (docs/api.md, "Notifications").

import type { AgentRef } from "./agent";
import { api } from "./client";

export type NotificationKind = "thread_created" | "reply" | "thread_resolved" | "revision_published" | "proposal_created" | "proposal_applied" | "proposal_rejected";

export interface Notification {
  id: string;
  kind: NotificationKind;
  project: { id: string; name: string };
  thread_id: string | null;
  comment_id: string | null;
  revision_number: number | null;
  /** Set for the proposal kinds (`excerpt` is then the proposal title). */
  proposal_number: number | null;
  /** The thread's current anchor; null for revisions. */
  anchor: { table: string; column: string | null } | null;
  /** Null once the user is deleted. */
  actor: { id: string; name: string } | null;
  /** Set when the actor used an API token. */
  agent: AgentRef | null;
  excerpt: string;
  created_at: string;
  read_at: string | null;
}

export interface NotificationQuery {
  unreadOnly?: boolean;
  /** Id of the last item of the previous page. */
  before?: string;
  limit?: number;
}

export function listNotifications(q: NotificationQuery = {}) {
  const params = new URLSearchParams();
  if (q.unreadOnly) params.set("unread_only", "true");
  if (q.before) params.set("before", q.before);
  if (q.limit) params.set("limit", String(q.limit));
  const s = params.toString();
  return api<Notification[]>("GET", `/api/notifications${s ? `?${s}` : ""}`);
}

export const getUnreadCount = async () => (await api<{ count: number }>("GET", "/api/notifications/unread_count")).count;

export const markRead = (body: { ids: string[] } | { all: true; project_id?: string }) =>
  api<void>("POST", "/api/notifications/read", body);
