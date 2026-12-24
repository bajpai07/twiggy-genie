/**
 * Deterministic ranking of "other options" when the user's request found nothing, or was too vague to pick from.
 * Relevance first (shared words with the request, same kind of dish, same cuisine), then rating, then price, then id.
 * Safety is not decided here: every candidate already comes from a profile-filtered server search.
 */

export type AltCandidate = { dishId: string; dish: string; restaurant: string; cuisine: string; rating: number; price: number };

/** Kinds of dish, by words in the dish name. The data has no dish-category field, so this is the usable type signal (plus the restaurant cuisine). */
const KINDS: Record<string, string[]> = {
  rice: ["biryani", "pulao", "rice", "khichdi", "pilaf"],
  bread: ["roti", "naan", "paratha", "kulcha", "thepla", "puri", "bhatura"],
  south: ["dosa", "idli", "uttapam", "upma", "vada", "sambar", "appam"],
  curry: ["curry", "masala", "paneer", "korma", "tikka", "makhani", "dal", "kadai", "bhurji", "chettinad"],
  snack: ["chaat", "samosa", "pav", "dabeli", "bhel", "kachori", "roll", "sandwich", "burger", "pizza", "fries"],
  noodles: ["noodles", "manchurian", "momos", "hakka", "chowmein", "pasta"],
  dessert: ["gulab", "jamun", "rasmalai", "jalebi", "kheer", "halwa", "kulfi", "ice", "chikki", "payasam", "laddu", "barfi", "cake", "brownie", "sweet", "dessert"],
  side: ["raita", "papad", "chutney", "pickle", "salad", "lassi", "buttermilk", "soda", "juice", "tea", "coffee"],
};
const KIND_OF = new Map<string, string>(Object.entries(KINDS).flatMap(([k, ws]) => ws.map((w) => [w, k] as const)));

/** Words that say what the user wants to be fed, not what dish: with only these left, the request is vague. */
const NOT_A_DISH = new Set([
  "food", "dinner", "lunch", "breakfast", "snack", "snacks", "meal", "something", "anything", "order", "want", "need", "get", "give", "send", "bring", "please", "the", "and", "for", "two", "three", "one", "some", "any",
  "veg", "vegetarian", "nonveg", "vegan", "jain", "gluten", "free", "dairy", "peanut", "peanuts", "spicy", "cheap", "cheaper", "quick", "fast", "under", "within", "minutes", "with", "without", "from", "near", "hungry", "eat", "good", "best", "tasty",
]);

const words = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3).map((w) => w.replace(/(es|s)$/, (m, _x, i, full) => (full.length - m.length >= 3 ? "" : m)));

export const queryDishWords = (query: string) => words(query).filter((w) => !NOT_A_DISH.has(w));
export const isVague = (query: string) => queryDishWords(query).length === 0;

export function rankAlternatives(query: string, pool: AltCandidate[], n: number): AltCandidate[] {
  const q = queryDishWords(query);
  const vague = q.length === 0;
  const wantedKinds = new Set(q.map((w) => KIND_OF.get(w)).filter((k): k is string => !!k));
  const scored = pool.map((c) => {
    const name = words(c.dish);
    const kinds = new Set(name.map((w) => KIND_OF.get(w)).filter((k): k is string => !!k));
    const overlap = q.filter((w) => name.includes(w)).length;
    const sameKind = [...wantedKinds].some((k) => kinds.has(k)) ? 1 : 0;
    const cuisine = c.cuisine.toLowerCase();
    const sameCuisine = q.some((w) => cuisine.includes(w)) ? 1 : 0;
    // a vague request ("dinner") is for a main dish: desserts, drinks and sides only come last
    const offMenu = vague && (kinds.has("dessert") || kinds.has("side") || cuisine.includes("dessert")) ? 1 : 0;
    // "dessert" (or a side) asked for explicitly is not off-menu
    const relevance = overlap * 3 + sameKind * 4 + sameCuisine * 2 - offMenu * 10;
    return { c, relevance };
  });
  scored.sort((a, b) => b.relevance - a.relevance || b.c.rating - a.c.rating || a.c.price - b.c.price || a.c.dishId.localeCompare(b.c.dishId));
  // one option per restaurant first, so the list is not three dishes of the same place
  const out: AltCandidate[] = [];
  const seen = new Set<string>();
  for (const { c } of scored) if (!seen.has(c.restaurant) && out.length < n) { seen.add(c.restaurant); out.push(c); }
  for (const { c } of scored) if (out.length < n && !out.includes(c)) out.push(c);
  return out;
}

/** Dish words of the same kind as the request ("biryani" -> pulao, rice, khichdi): extra searches that can find real alternatives. */
export function relatedSearchTerms(query: string, max = 3): string[] {
  const q = queryDishWords(query);
  const kinds = [...new Set(q.map((w) => KIND_OF.get(w)).filter((k): k is string => !!k))];
  return [...new Set(kinds.flatMap((k) => KINDS[k]!.filter((w) => !q.includes(w))))].slice(0, max);
}
