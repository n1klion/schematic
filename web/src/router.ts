// A tiny History API router: `matchRoute` is pure, `useRoute` follows the address bar.

import { createElement, useSyncExternalStore } from "react";
import type { AnchorHTMLAttributes, MouseEvent } from "react";

export type Route =
  | { name: "home" }
  | { name: "examples" }
  | { name: "tokens" }
  | { name: "project"; projectId: string; fileId: string | null }
  | { name: "revision"; projectId: string; number: number; path: string | null }
  | { name: "proposal"; projectId: string; number: number; path: string | null }
  | { name: "share"; token: string }
  | { name: "notFound" };

/** Matches a URL path (no query) to a route. A trailing slash is ignored. */
export function matchRoute(pathname: string): Route {
  const parts = pathname.split("/").slice(1);
  if (parts[parts.length - 1] === "") parts.pop();
  if (parts.some((s) => s === "")) return { name: "notFound" };
  let seg: string[];
  try {
    seg = parts.map(decodeURIComponent);
  } catch {
    return { name: "notFound" };
  }
  const [a, b, c, d] = seg;
  if (seg.length === 0) return { name: "home" };
  if (a === "examples" && seg.length === 1) return { name: "examples" };
  if (a === "settings" && b === "tokens" && seg.length === 2) return { name: "tokens" };
  if (a === "s" && b && seg.length === 2) return { name: "share", token: b };
  if (a === "p" && b) {
    if (seg.length === 2) return { name: "project", projectId: b, fileId: null };
    if (seg.length === 4 && c === "f" && d) return { name: "project", projectId: b, fileId: d };
    // `/p/:id/r/:n` or `/p/:id/r/:n/f/<path>`, and the same under `/p/:id/proposals/:n`; the path may be one
    // encoded segment or several.
    const name = c === "r" ? "revision" : c === "proposals" ? "proposal" : null;
    if (name && d && /^[1-9]\d{0,8}$/.test(d)) {
      if (seg.length === 4) return { name, projectId: b, number: Number(d), path: null };
      if (seg.length >= 6 && seg[4] === "f") {
        return { name, projectId: b, number: Number(d), path: seg.slice(5).join("/") };
      }
    }
  }
  return { name: "notFound" };
}

const EVENT = "schematic:navigate";

function subscribe(cb: () => void) {
  window.addEventListener("popstate", cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("popstate", cb);
    window.removeEventListener(EVENT, cb);
  };
}

/** Goes to `path` (it may carry a query) without reloading the page. */
export function navigate(path: string, opts?: { replace?: boolean }) {
  if (opts?.replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  window.dispatchEvent(new Event(EVENT));
}

/** The thread id of `?thread=<id>` in a URL search string (as set by a notification), or null. */
export function parseThreadParam(search: string): string | null {
  const v = new URLSearchParams(search).get("thread");
  return v !== null && /^[0-9a-fA-F-]{8,64}$/.test(v) ? v.toLowerCase() : null;
}

/** True for `?panel=proposals`: the link back from a proposal review opens the proposals panel. */
export const parseProposalsParam = (search: string): boolean => new URLSearchParams(search).get("panel") === "proposals";

/** What a revision is compared with: the previous one, the current draft, or another revision. */
export type CompareTarget = { kind: "previous" } | { kind: "draft" } | { kind: "revision"; number: number };

/** `?compare=prev|draft|<n>` of a revision URL, or null (absent or invalid). */
export function parseCompareParam(search: string): CompareTarget | null {
  const v = new URLSearchParams(search).get("compare");
  if (v === "prev") return { kind: "previous" };
  if (v === "draft") return { kind: "draft" };
  if (v !== null && /^[1-9]\d{0,8}$/.test(v)) return { kind: "revision", number: Number(v) };
  return null;
}

/** The value of `?compare=` for a target (the inverse of `parseCompareParam`). */
export const compareParam = (t: CompareTarget): string => (t.kind === "previous" ? "prev" : t.kind === "draft" ? "draft" : String(t.number));

/** True for `?changes=1` on a draft URL: highlight the unpublished changes against the latest revision. */
export const parseChangesParam = (search: string): boolean => new URLSearchParams(search).get("changes") === "1";

/** The current query string of the address bar (with the `?`, or ""); re-renders on navigation. */
export function useSearch(): string {
  return useSyncExternalStore(subscribe, () => location.search);
}

/** The current `?thread=` of the address bar; re-renders on navigation. */
export function useThreadParam(): string | null {
  const search = useSyncExternalStore(subscribe, () => location.search);
  return parseThreadParam(search);
}

/** The current route; re-renders on navigation and on back/forward. */
export function useRoute(): Route {
  const pathname = useSyncExternalStore(subscribe, () => location.pathname);
  return matchRoute(pathname);
}

/** True for a plain left click that the browser would handle as same-tab navigation. */
export function isPlainClick(e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">) {
  return !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** An `<a>` that navigates in-app; modifier and middle clicks keep the browser's behaviour (new tab). */
export function Link({ to, replace, onClick, target, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; replace?: boolean }) {
  return createElement("a", {
    ...rest,
    href: to,
    target,
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(e);
      if (!isPlainClick(e) || (target && target !== "_self")) return;
      e.preventDefault();
      navigate(to, { replace });
    },
  });
}

/** The URL of a revision (optionally of one of its files) that `matchRoute` understands. */
export function revisionPath(projectId: string, number: number, path?: string | null, compare?: CompareTarget | null): string {
  const base = `/p/${encodeURIComponent(projectId)}/r/${number}`;
  const url = path ? `${base}/f/${encodeURIComponent(path)}` : base;
  return compare ? `${url}?compare=${compareParam(compare)}` : url;
}

/** The URL of a draft file (`/p/:id/f/:fileId`, or the project when `fileId` is null), optionally with `?changes=1`. */
export function draftPath(projectId: string, fileId: string | null, changes = false): string {
  const base = `/p/${encodeURIComponent(projectId)}${fileId ? `/f/${encodeURIComponent(fileId)}` : ""}`;
  return changes ? `${base}?changes=1` : base;
}

/** The URL of a proposal review (optionally of one of its files) that `matchRoute` understands. */
export function proposalPath(projectId: string, number: number, path?: string | null): string {
  const base = `/p/${encodeURIComponent(projectId)}/proposals/${number}`;
  return path ? `${base}/f/${encodeURIComponent(path)}` : base;
}

/** The project page with the proposals panel open. */
export const proposalsListPath = (projectId: string): string => `/p/${encodeURIComponent(projectId)}?panel=proposals`;
