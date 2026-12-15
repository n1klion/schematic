import { useCallback, useEffect, useState } from "react";
import { type Count, getCounts } from "../api/comments";

/** How often the counts are refetched while the page is visible. */
const POLL_MS = 60_000;

/**
 * Open-thread counts of the whole project (one cheap request; the open file's markers are a filter of it) and a
 * refresh tick. `refresh()` is the single entry point to bring every comments view up to date: own mutations call it,
 * and so do the focus and the 60 s timer here (and a notification, later). Panels refetch when `tick` changes.
 */
export function useComments(projectId: string, userId: string | undefined) {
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
    const timer = setInterval(go, POLL_MS);
    window.addEventListener("focus", go);
    document.addEventListener("visibilitychange", go);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", go);
      document.removeEventListener("visibilitychange", go);
    };
  }, [refresh]);

  return { counts, tick, refresh };
}
