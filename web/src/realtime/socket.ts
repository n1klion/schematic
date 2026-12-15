// One WebSocket per tab (`/api/ws`, docs/api.md "WebSocket"): reconnects with exponential backoff and fans the
// messages out to subscribers. The browser's `WebSocket` and the timers are injectable for tests.

import type { Notification } from "../api/notifications";

export type ProjectChange = "comments" | "revision" | "files" | "proposals";

export type ServerMessage =
  | { type: "notification"; notification: Notification }
  | { type: "project_changed"; project_id: string; what: ProjectChange }
  | { type: "unread"; count: number };

/** Events subscribers can listen to: the server messages by `type`, and `status` (true while connected). */
export interface Events {
  notification: Extract<ServerMessage, { type: "notification" }>;
  project_changed: Extract<ServerMessage, { type: "project_changed" }>;
  unread: Extract<ServerMessage, { type: "unread" }>;
  status: boolean;
}

export const BACKOFF_MIN_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;

/**
 * The wait before reconnect attempt number `attempt` (0 for the first): 1 s, 2 s, 4 s ... up to 30 s, each lowered
 * by up to 25 % of random jitter (`random()` in [0, 1); 1 means no jitter) so that many tabs do not reconnect
 * in lockstep after a server restart.
 */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(attempt, 16));
  return Math.round(cap * (0.75 + 0.25 * random()));
}

/** The slice of the browser's `WebSocket` that is used. */
export interface SocketLike {
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  close(): void;
}

export interface ClientOptions {
  url: () => string;
  create?: (url: string) => SocketLike;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

type Listener<K extends keyof Events> = (e: Events[K]) => void;

export class RealtimeClient {
  private socket: SocketLike | null = null;
  private timer: unknown = null;
  private attempt = 0;
  private wanted = false;
  private up = false;
  private listeners: { [K in keyof Events]: Set<Listener<K>> } = {
    notification: new Set(),
    project_changed: new Set(),
    unread: new Set(),
    status: new Set(),
  };
  private readonly create: (url: string) => SocketLike;
  private readonly random: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(private readonly opts: ClientOptions) {
    this.create = opts.create ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.random = opts.random ?? Math.random;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  /** True while the socket is open and has delivered its first message. */
  get connected(): boolean {
    return this.up;
  }

  /** Starts (and keeps) the connection; calling it again changes nothing. */
  start() {
    if (this.wanted) return;
    this.wanted = true;
    this.attempt = 0;
    this.connect();
  }

  /** Closes the connection and stops reconnecting. */
  stop() {
    this.wanted = false;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      s.close();
    }
    this.setUp(false);
  }

  on<K extends keyof Events>(type: K, cb: Listener<K>): () => void {
    this.listeners[type].add(cb);
    return () => this.listeners[type].delete(cb);
  }

  private emit<K extends keyof Events>(type: K, e: Events[K]) {
    for (const cb of [...this.listeners[type]]) cb(e);
  }

  private setUp(up: boolean) {
    if (this.up === up) return;
    this.up = up;
    this.emit("status", up);
  }

  private connect() {
    this.timer = null;
    let s: SocketLike;
    try {
      s = this.create(this.opts.url());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = s;
    s.onmessage = (e) => {
      // The server sends `unread` right after the handshake: that is the proof of a working connection.
      if (this.socket !== s) return;
      this.attempt = 0;
      this.setUp(true);
      const m = parse(e.data);
      if (m) this.emit(m.type, m as never);
    };
    s.onclose = () => {
      if (this.socket !== s) return;
      this.socket = null;
      this.setUp(false);
      this.scheduleReconnect();
    };
    s.onerror = () => {}; // `close` follows
  }

  private scheduleReconnect() {
    if (!this.wanted || this.timer !== null) return;
    const wait = backoffDelay(this.attempt++, this.random);
    this.timer = this.setTimer(() => this.connect(), wait);
  }
}

/** A server message, or null for anything unexpected. */
export function parse(data: unknown): ServerMessage | null {
  if (typeof data !== "string") return null;
  let v: unknown;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const m = v as Record<string, unknown>;
  if (m.type === "unread" && typeof m.count === "number") return v as ServerMessage;
  if (m.type === "notification" && typeof m.notification === "object" && m.notification !== null) return v as ServerMessage;
  if (m.type === "project_changed" && typeof m.project_id === "string" && (m.what === "comments" || m.what === "revision" || m.what === "files")) {
    return v as ServerMessage;
  }
  return null;
}

/** `ws(s)://<host>/api/ws` for the current page. */
export function defaultUrl(): string {
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/ws`;
}

/** The tab's shared client; it connects only after `start()` (when someone is signed in). */
export const realtime = new RealtimeClient({ url: defaultUrl });
