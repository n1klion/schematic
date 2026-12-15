import { describe, expect, it } from "vitest";
import { exportBaseName, exportFileName, fileStem, slug } from "./options";

describe("file names", () => {
  it("takes the stem of a path", () => {
    expect(fileStem("schema.schm")).toBe("schema");
    expect(fileStem("db/shop.v2.schm")).toBe("shop.v2");
    expect(fileStem("README")).toBe("README");
    expect(fileStem(".hidden")).toBe(".hidden");
  });

  it("makes a safe slug", () => {
    expect(slug("My Shop / Prod")).toBe("My-Shop-Prod");
    expect(slug("  ")).toBe("diagram");
    expect(slug("../etc")).toBe("etc");
  });

  it("names exports <project>-<stem>[-r<n>].<ext>", () => {
    expect(exportFileName(exportBaseName("Shop DB", "schema.schm", null), "png")).toBe("Shop-DB-schema.png");
    expect(exportFileName(exportBaseName("Shop DB", "a/schema.schm", 3), "svg")).toBe("Shop-DB-schema-r3.svg");
    expect(exportFileName(exportBaseName("shop", "main.schm", 12), "sql")).toBe("shop-main-r12.sql");
    expect(exportFileName(exportBaseName("shop", "main.schm", null), "mongoose")).toBe("shop-main.models.ts");
  });
});
