import { useCallback, useEffect, useState } from "react";
import { type Count, getCounts } from "../api/comments";

/** How often the counts are refetched while the page is visible and no live socket delivers changes. */
const POLL_MS = 60_000;

/**
 * Open-thread counts of the whole project (one cheap request; the open file's markers are a filter of it) and a
 * refresh tick. `refresh()` is the single entry point to bring every comments view up to date: own mutations call it,
 * and so do the socket's `project_changed` message, the focus, and (only while the socket is down) the 60 s timer here.
 * Panels refetch when `tick` changes.
 */
export function useComments(projectId: string, userId: string | undefined, live: boolean) {
  const [counts, setCounts] = useState<Count[]>([]);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    getCounts(projectId).then(
      (c) => !cancelled && setCounts(c),
      () => {}, // keep the old counts; the next refresh tries again
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, userId, tick]);

  useEffect(() => {
    const visible = () => document.visibilityState === "visible";
    const go = () => visible() && refresh();
    // The timer is the fallback for anonymous visitors and for a dropped socket.
    const timer = live ? null : setInterval(go, POLL_MS);
    window.addEventListener("focus", go);
    document.addEventListener("visibilitychange", go);
    return () => {
      if (timer !== null) clearInterval(timer);
      window.removeEventListener("focus", go);
      document.removeEventListener("visibilitychange", go);
    };
  }, [refresh, live]);

  return { counts, tick, refresh };
}
