/** A short relative time such as "just now", "5 min ago", "3 h ago", "2 d ago"; older than 30 days: the date. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(s / 3600);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(s / 86400);
  if (d <= 30) return `${d} d ago`;
  return new Date(t).toISOString().slice(0, 10);
}
