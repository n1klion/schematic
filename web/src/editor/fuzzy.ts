// Fuzzy-ish matching for the "Go to table" quick pick.

/** Score of `query` against `text` (higher is better), or null when the query is not a subsequence of the text. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  if (q === "") return 0;
  let score = 0;
  let from = 0;
  let prev = -2;
  for (let k = 0; k < q.length; k++) {
    const i = s.indexOf(q[k]!, from);
    if (i < 0) return null;
    // consecutive characters, and characters at a word start, count more
    if (i === prev + 1) score += 5;
    const before = i === 0 ? "." : s[i - 1]!;
    if (before === "." || before === "_" || before === " " || before === "-") score += 4;
    score += i === 0 ? 3 : 0;
    if (k > 0) score -= Math.min(i - from, 5) * 0.2;
    prev = i;
    from = i + 1;
  }
  const exact = s.indexOf(q);
  if (exact >= 0) score += 10 + (exact === 0 ? 5 : 0);
  return score - s.length * 0.05;
}

/** The best `limit` items for `query`, best first; all items (in order) for an empty query. */
export function fuzzyFilter<T>(items: T[], query: string, text: (item: T) => string, limit = 50): T[] {
  const q = query.trim();
  if (q === "") return items.slice(0, limit);
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    const score = fuzzyScore(q, text(item));
    if (score !== null) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}
