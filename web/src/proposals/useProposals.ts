import { useEffect, useState } from "react";
import { listProposals } from "../api/proposals";

/** The number of open proposals of a project, refetched when `tick` changes (a socket event) and after a reconnect. */
export function useOpenCount(projectId: string, tick: number, live: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    listProposals(projectId, { status: "open", limit: 200 }).then(
      (items) => !cancelled && setCount(items.length),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, tick, live]);
  return count;
}
