import { useCallback, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="relative"
          aria-label={count > 0 ? `Notifications, ${count} unread` : "Notifications"}
          title="Notifications"
        >
          <Bell />
          {badge && (
            <Badge className="absolute -top-1 -right-1 h-4 min-w-4 justify-center px-1 text-[10px] leading-none">{badge}</Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 gap-0 p-0" aria-label="Notifications">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <strong className="text-sm">Notifications</strong>
          <Button variant="link" size="sm" disabled={count === 0} onClick={() => void readAll()}>
            Mark all as read
          </Button>
        </div>
        <ScrollArea
          className="h-96"
          onScrollCapture={(e) => {
            const el = e.target as HTMLElement;
            if (more && !busy && items && items.length > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
              void load(items[items.length - 1]!.id);
            }
          }}
        >
          <div className="flex flex-col">
            {items?.map((n) => (
              <Link
                key={n.id}
                to={notificationPath(n)}
                className={cn("flex items-start gap-2 border-b border-border px-3 py-2 text-sm last:border-b-0 hover:bg-accent", n.read_at === null && "bg-selected")}
                onClick={() => openItem(n)}
              >
                <span
                  className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read_at === null ? "bg-primary" : "bg-transparent")}
                  aria-label={n.read_at === null ? "Unread" : undefined}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span>
                    <strong>{actorName(n)}</strong>
                    {n.agent && (
                      <Badge variant="secondary" className="mx-1 px-1.5 py-0 text-[10px] uppercase">
                        agent
                      </Badge>
                    )}{" "}
                    {notificationVerb(n)}
                  </span>
                  {notificationDetail(n) && <span className="line-clamp-2 text-muted-foreground">{notificationDetail(n)}</span>}
                  <span className="text-xs text-muted-foreground">
                    {n.project.name} · {relativeTime(n.created_at)}
                  </span>
                </span>
              </Link>
            ))}
            {items?.length === 0 && <div className="p-4 text-center text-sm text-muted-foreground">No notifications yet.</div>}
            {items === null && !error && <div className="p-4 text-center text-sm text-muted-foreground">Loading…</div>}
            {busy && items !== null && items.length > 0 && <div className="p-4 text-center text-sm text-muted-foreground">Loading…</div>}
            {error && (
              <div className="p-4 text-center text-sm text-destructive" role="alert">
                {error}
              </div>
            )}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
