/**
 * Fuzzy restaurant-name matching with "did you mean" candidates.
 *
 * Rule: the NUMBER in a name ("Spice House 7") is never enough on its own. Candidates are chosen by
 * the text part ("spice house"); the number only decides whether a match is EXACT. If the text
 * matches but the number does not, the restaurants are offered as candidates and the agent must ask.
 */
export type NameCandidate = { id: string; name: string; city: string; similarity: number };
export type NameMatch = {
  status: "exact" | "candidates" | "none";
  candidates: NameCandidate[];
  total_candidates: number;
};

const THRESHOLD = 0.72;
const MAX_CANDIDATES = 5;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Splits "Spice House 7" into text "spice house" and number "7" (trailing digits only). */
function split(s: string): { text: string; num: string | null } {
  const n = norm(s);
  const m = /^(.*?)\s*(\d+)$/.exec(n);
  return m ? { text: m[1]!.trim(), num: m[2]! } : { text: n, num: null };
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length]![b.length]!;
}

/** 0..1, case/spacing/punctuation insensitive. Tokens contained in the other text score 0.9. */
export function similarity(a: string, b: string): number {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const lev = 1 - levenshtein(x, y) / Math.max(x.length, y.length);
  const xt = x.split(" ");
  const yt = y.split(" ");
  const contained = xt.every((t) => yt.includes(t)) || yt.every((t) => xt.includes(t)) ? 0.9 : 0;
  return Math.max(lev, contained);
}

export function matchRestaurantName(
  query: string,
  restaurants: readonly { id: string; name: string; city: string }[],
): NameMatch {
  const q = split(query);
  if (q.text.length < 2) return { status: "none", candidates: [], total_candidates: 0 }; // number alone never matches

  const scored = restaurants
    .map((r) => {
      const n = split(r.name);
      return { r, n, score: similarity(q.text, n.text) };
    })
    .filter((x) => x.score >= THRESHOLD);

  // EXACT needs the whole name: text AND number when the query has a number, else one unique name.
  const sameText = scored.filter((x) => x.score === 1);
  const exactHits =
    q.num !== null ? sameText.filter((x) => x.n.num === q.num) : sameText.length === 1 ? sameText : [];
  const view = (x: (typeof scored)[number]): NameCandidate => ({
    id: x.r.id, name: x.r.name, city: x.r.city, similarity: Math.round(x.score * 100) / 100,
  });

  if (exactHits.length === 1) {
    return { status: "exact", candidates: [view(exactHits[0]!)], total_candidates: 1 };
  }
  if (scored.length === 0) return { status: "none", candidates: [], total_candidates: 0 };

  const sorted = [...scored].sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.n.num === q.num) - Number(a.n.num === q.num) ||
      a.r.id.localeCompare(b.r.id),
  );
  return { status: "candidates", candidates: sorted.slice(0, MAX_CANDIDATES).map(view), total_candidates: sorted.length };
}
