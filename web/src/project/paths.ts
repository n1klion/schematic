/** Checks a file path the way the server does (docs/api.md); returns a message, or null when valid. */
export function validatePath(path: string): string | null {
  if (path.length === 0) return "Enter a path.";
  if (path.length > 200) return "The path is at most 200 characters.";
  if (!path.endsWith(".schm")) return "The path must end with .schm.";
  if (path.startsWith("/") || path.endsWith("/")) return "No leading or trailing slash.";
  if (path.includes("//")) return "No double slash.";
  if (path.includes("..")) return "No `..` in the path.";
  if (path.includes("\\")) return "No backslash.";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return "No control characters.";
  return null;
}
