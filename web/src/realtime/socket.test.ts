import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKOFF_MAX_MS, RealtimeClient, type SocketLike, backoffDelay, parse } from "./socket";

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  close() {
    this.closed = true;
  }
  send(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  drop() {
    this.onclose?.({});
  }
}

const client = (random = () => 1) => new RealtimeClient({ url: () => "ws://x/api/ws", create: (u) => new FakeSocket(u), random });

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("backoffDelay", () => {
  it("doubles from 1 s up to 30 s", () => {
    const delays = [0, 1, 2, 3, 4, 5, 6, 20].map((n) => backoffDelay(n, () => 1));
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it("jitters downwards by at most a quarter", () => {
    expect(backoffDelay(0, () => 0)).toBe(750);
    expect(backoffDelay(10, () => 0)).toBe(Math.round(BACKOFF_MAX_MS * 0.75));
    for (let i = 0; i < 50; i++) {
      const d = backoffDelay(3);
      expect(d).toBeGreaterThanOrEqual(6000);
      expect(d).toBeLessThanOrEqual(8000);
    }
  });
});

describe("RealtimeClient", () => {
  it("reconnects with growing delays and resets after a message", () => {
    const c = client();
    c.start();
    expect(FakeSocket.all).toHaveLength(1);
    // The server never answers: every attempt fails, the waits grow.
    for (const wait of [1000, 2000, 4000]) {
      FakeSocket.all.at(-1)!.drop();
      const before = FakeSocket.all.length;
      vi.advanceTimersByTime(wait - 1);
      expect(FakeSocket.all).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(before + 1);
    }
    // A working connection resets the schedule.
    FakeSocket.all.at(-1)!.send({ type: "unread", count: 0 });
    expect(c.connected).toBe(true);
    FakeSocket.all.at(-1)!.drop();
    expect(c.connected).toBe(false);
    const n = FakeSocket.all.length;
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(n + 1);
  });

  it("delivers messages by type and reports the status", () => {
    const c = client();
    const unread = vi.fn();
    const changed = vi.fn();
    const status = vi.fn();
    c.on("unread", unread);
    c.on("project_changed", changed);
    c.on("status", status);
    c.start();
    const s = FakeSocket.all[0]!;
    s.send({ type: "unread", count: 3 });
    s.send({ type: "project_changed", project_id: "p", what: "files" });
    s.send({ type: "nonsense" });
    s.onmessage?.({ data: "not json" });
    expect(unread).toHaveBeenCalledWith({ type: "unread", count: 3 });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(status.mock.calls).toEqual([[true]]);
    s.drop();
    expect(status.mock.calls).toEqual([[true], [false]]);
  });

  it("unsubscribes", () => {
    const c = client();
    const cb = vi.fn();
    const off = c.on("unread", cb);
    c.start();
    off();
    FakeSocket.all[0]!.send({ type: "unread", count: 1 });
    expect(cb).not.toHaveBeenCalled();
  });

  it("stop closes the socket and cancels the pending reconnect", () => {
    const c = client();
    c.start();
    const s = FakeSocket.all[0]!;
    s.send({ type: "unread", count: 0 });
    c.stop();
    expect(s.closed).toBe(true);
    expect(c.connected).toBe(false);
    c.start();
    FakeSocket.all.at(-1)!.drop();
    c.stop();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("start twice opens one socket", () => {
    const c = client();
    c.start();
    c.start();
    expect(FakeSocket.all).toHaveLength(1);
    expect(FakeSocket.all[0]!.url).toBe("ws://x/api/ws");
  });
});

describe("parse", () => {
  it("accepts the three message types and rejects the rest", () => {
    expect(parse('{"type":"unread","count":2}')).toEqual({ type: "unread", count: 2 });
    expect(parse('{"type":"project_changed","project_id":"p","what":"comments"}')).not.toBeNull();
    expect(parse('{"type":"project_changed","project_id":"p","what":"layout"}')).toBeNull();
    expect(parse('{"type":"unread"}')).toBeNull();
    expect(parse("[]")).toBeNull();
    expect(parse(new ArrayBuffer(1))).toBeNull();
  });
});
