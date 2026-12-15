import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyScore } from "./fuzzy";

describe("fuzzy", () => {
  it("requires a subsequence", () => {
    expect(fuzzyScore("usr", "main.users")).not.toBeNull();
    expect(fuzzyScore("xyz", "main.users")).toBeNull();
    expect(fuzzyScore("", "anything")).toBe(0);
  });

  it("ranks prefix and consecutive matches first", () => {
    const items = ["main.order_items", "main.orders", "app.orders_archive", "main.users"];
    expect(fuzzyFilter(items, "orders", (s) => s).slice(0, 2)).toEqual(["main.orders", "app.orders_archive"]);
    expect(fuzzyFilter(items, "oi", (s) => s)[0]).toBe("main.order_items");
  });

  it("is case-insensitive and limits the result", () => {
    expect(fuzzyFilter(["Users"], "US", (s) => s)).toEqual(["Users"]);
    expect(fuzzyFilter(["a", "b", "c"], "", (s) => s, 2)).toEqual(["a", "b"]);
  });
});
