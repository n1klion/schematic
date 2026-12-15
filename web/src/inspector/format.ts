import type { Value } from "../model";

/** A setting or default value as short text. */
export function formatValue(v: Value | null | undefined): string {
  if (!v) return "";
  switch (v.kind) {
    case "flag":
      return "true";
    case "null":
      return "null";
    case "bool":
      return String(v.value);
    case "str":
      return `'${String(v.value)}'`;
    case "expr":
      return `\`${String(v.value)}\``;
    case "list":
      return `(${(Array.isArray(v.value) ? (v.value as Value[]) : []).map(formatValue).join(", ")})`;
    default:
      return String(v.value ?? "");
  }
}
