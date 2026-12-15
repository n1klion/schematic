// A tiny History API router: `matchRoute` is pure, `useRoute` follows the address bar.

import { createElement, useSyncExternalStore } from "react";
import type { AnchorHTMLAttributes, MouseEvent } from "react";

export type Route =
  | { name: "home" }
  | { name: "examples" }
  | { name: "project"; projectId: string; fileId: string | null }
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
  if (a === "s" && b && seg.length === 2) return { name: "share", token: b };
  if (a === "p" && b) {
    if (seg.length === 2) return { name: "project", projectId: b, fileId: null };
    if (seg.length === 4 && c === "f" && d) return { name: "project", projectId: b, fileId: d };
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
