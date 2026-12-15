import type { Engine, TableKind } from "../model";

export const ENGINE_BADGE: Record<Engine, string> = { postgres: "PG", mongodb: "Mongo", clickhouse: "CH" };

export const KIND_NAME: Record<TableKind, string> = {
  table: "table",
  collection: "collection",
  embed: "embed",
  view: "view",
  materialized_view: "materialized view",
  dictionary: "dictionary",
};

/** Short kind shown next to a name in lists; empty for plain tables and collections. */
export const KIND_SHORT: Partial<Record<TableKind, string>> = {
  embed: "embed",
  view: "view",
  materialized_view: "mat. view",
  dictionary: "dict",
};
