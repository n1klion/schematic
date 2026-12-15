import { useCallback, useEffect, useRef, useState } from "react";
import { type Notification, getUnreadCount, listNotifications, markRead } from "../api/notifications";
import { relativeTime } from "../project/time";
import { useRealtime, useRealtimeConnected } from "../realtime/hooks";
import { Link } from "../router";
import { actorName, badgeText, notificationDetail, notificationPath, notificationVerb } from "./format";

const PAGE = 30;

/** The header bell: unread counter (live over the socket) and a dropdown with the latest notifications. */
export function NotificationBell() {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const loading = useRef(false);
  const connected = useRealtimeConnected();

  // The counter: fetched on mount and after every (re)connect (nothing is queued while offline), then pushed.
  useEffect(() => {
    let cancelled = false;
    getUnreadCount().then(
      (n) => !cancelled && setCount(n),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [connected]);
  useRealtime("unread", (m) => setCount(m.count));
  useRealtime("notification", (m) => setItems((cur) => (cur && !cur.some((n) => n.id === m.notification.id) ? [m.notification, ...cur] : cur)));

  const load = useCallback(async (before?: string) => {
    if (loading.current) return;
    loading.current = true;
    setBusy(true);
    setError(null);
    try {
      const page = await listNotifications({ before, limit: PAGE });
      setItems((cur) => (before && cur ? [...cur, ...page.filter((n) => !cur.some((c) => c.id === n.id))] : page));
      setMore(page.length === PAGE);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load notifications");
    } finally {
      loading.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => e.target instanceof Node && !root.current?.contains(e.target) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const readLocally = (ids: Set<string> | null) => {
    const now = new Date().toISOString();
    setItems((cur) => cur && cur.map((n) => (n.read_at === null && (ids === null || ids.has(n.id)) ? { ...n, read_at: now } : n)));
  };

  const openItem = (n: Notification) => {
    setOpen(false);
    if (n.read_at !== null) return;
    readLocally(new Set([n.id]));
    setCount((c) => Math.max(0, c - 1));
    markRead({ ids: [n.id] }).catch(() => {});
  };

  const readAll = async () => {
    try {
      await markRead({ all: true });
      readLocally(null);
      setCount(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not mark as read");
    }
  };

  const badge = badgeText(count);
  return (
    <div className="bell" ref={root}>
      <button
        className="bell-button"
        aria-label={count > 0 ? `Notifications, ${count} unread` : "Notifications"}
        aria-expanded={open}
        title="Notifications"
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <path d="M8 2a4 4 0 0 0-4 4v2.5L2.5 11h11L12 8.5V6a4 4 0 0 0-4-4Z" strokeLinejoin="round" />
          <path d="M6.5 13a1.5 1.5 0 0 0 3 0" strokeLinecap="round" />
        </svg>
        {badge && <span className="bell-badge">{badge}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="Notifications">
          <div className="bell-head">
            <strong>Notifications</strong>
            <span className="grow" />
            <button className="link" disabled={count === 0} onClick={() => void readAll()}>
              Mark all as read
            </button>
          </div>
          <div
            className="bell-list"
            onScroll={(e) => {
              const el = e.currentTarget;
              if (more && !busy && items && items.length > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
                void load(items[items.length - 1]!.id);
              }
            }}
          >
            {items?.map((n) => (
              <Link key={n.id} to={notificationPath(n)} className={`bell-item${n.read_at === null ? " unread" : ""}`} onClick={() => openItem(n)}>
                <span className="bell-dot" aria-label={n.read_at === null ? "Unread" : undefined} />
                <span className="bell-body">
                  <span className="bell-line">
                    <strong>{actorName(n)}</strong>{n.agent && <span className="badge agent">agent</span>} {notificationVerb(n)}
                  </span>
                  {notificationDetail(n) && <span className="bell-excerpt">{notificationDetail(n)}</span>}
                  <span className="bell-meta muted">
                    {n.project.name} · {relativeTime(n.created_at)}
                  </span>
                </span>
              </Link>
            ))}
            {items?.length === 0 && <div className="list-note">No notifications yet.</div>}
            {items === null && !error && <div className="list-note">Loading…</div>}
            {busy && items !== null && items.length > 0 && <div className="list-note">Loading…</div>}
            {error && (
              <div className="list-note error" role="alert">
                {error}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
