import { describe, expect, it } from "vitest";
import { relativeTime } from "./time";

const now = Date.parse("2026-06-15T12:00:00Z");
const ago = (s: number) => new Date(now - s * 1000).toISOString();

describe("relativeTime", () => {
  it("formats minutes, hours and days", () => {
    expect(relativeTime(ago(5), now)).toBe("just now");
    expect(relativeTime(ago(5 * 60), now)).toBe("5 min ago");
    expect(relativeTime(ago(3 * 3600), now)).toBe("3 h ago");
    expect(relativeTime(ago(2 * 86400), now)).toBe("2 d ago");
  });

  it("falls back to the date after a month", () => {
    expect(relativeTime("2026-01-02T10:00:00Z", now)).toBe("2026-01-02");
  });

  it("treats the future as now and bad input as empty", () => {
    expect(relativeTime(ago(-600), now)).toBe("just now");
    expect(relativeTime("garbage", now)).toBe("");
  });
});
