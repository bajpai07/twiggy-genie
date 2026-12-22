export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** One alias can expand to several allergens ("nuts" is ambiguous, so be safe and cover both). */
const ALIASES: Record<string, Allergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], curd: ["dairy"], cheese: ["dairy"], paneer: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"], atta: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  tree_nut: ["tree_nut"], "tree nut": ["tree_nut"], "tree nuts": ["tree_nut"], treenut: ["tree_nut"],
  cashew: ["tree_nut"], almond: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"], hazelnut: ["tree_nut"],
  nuts: ["peanut", "tree_nut"], nut: ["peanut", "tree_nut"],
  egg: ["egg"], eggs: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"],
  crab: ["shellfish"], lobster: ["shellfish"],
};

export type AllergenNormalisation = {
  allergens: Allergen[];
  /** Words we could not map. Never silently dropped. */
  unknown: string[];
  /** True when unknown is non-empty: the agent must ask the user what they meant. */
  needsClarification: boolean;
};

/** Words that only frame an allergy statement ("allergic to peanuts", "no shellfish", "gluten-free"). */
const FILLER = new Set([
  "allergy", "allergies", "allergic", "allergen", "intolerance", "intolerant", "sensitivity", "sensitive", "to", "no", "not", "free", "contains",
  "contain", "with", "and", "or", "of", "any", "all", "i", "am", "have", "has", "a", "an", "the", "my", "from", "avoid", "without", "is", "are",
]);

/** Maps one cleaned phrase (lower-case words separated by single spaces) to the allergens it names, or [] when it names none. */
function allergensInPhrase(key: string): { found: Allergen[]; leftover: string[] } {
  const words = key.split(" ").filter(Boolean);
  const found = new Set<Allergen>();
  const used = new Array<boolean>(words.length).fill(false);
  for (let i = 0; i < words.length; i++) {
    if (used[i]) continue;
    // prefer the two-word alias ("tree nut") over its single words
    for (const span of [2, 1]) {
      const chunk = words.slice(i, i + span);
      if (chunk.length < span) continue;
      const k = chunk.join(" ");
      const mapped = ALIASES[k] ?? ALIASES[chunk.join("_")] ?? ALIASES[chunk.join("")];
      if (!mapped) continue;
      mapped.forEach((a) => found.add(a));
      for (let j = i; j < i + span; j++) used[j] = true;
      break;
    }
  }
  const leftover = words.filter((w, i) => !used[i] && !FILLER.has(w));
  return { found: [...found], leftover };
}

export function normaliseAllergens(inputs: readonly string[]): AllergenNormalisation {
  const found = new Set<Allergen>();
  const unknown: string[] = [];
  for (const raw of inputs) {
    // "Tree-Nut", "tree_nut", " TREE NUT ", "Peanut allergy!" all reduce to plain lower-case words
    const key = raw.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!key) continue;
    // try "tree nut", "tree_nut" and "treenut" spellings
    const mapped = ALIASES[key] ?? ALIASES[key.replace(/ /g, "_")] ?? ALIASES[key.replace(/ /g, "")];
    if (mapped) {
      mapped.forEach((a) => found.add(a));
      continue;
    }
    // A sentence that names an allergen ("peanut allergy", "allergic to tree nuts", "no prawns") must protect like the bare word.
    // Over-blocking is the safe direction ("not allergic to eggs" still blocks eggs). Words we cannot place stay in `unknown`.
    const phrase = allergensInPhrase(key);
    phrase.found.forEach((a) => found.add(a));
    if (phrase.found.length === 0) unknown.push(key);
    else if (phrase.leftover.length > 0) unknown.push(key);
  }
  return { allergens: [...found], unknown, needsClarification: unknown.length > 0 };
}

/** Returns the user allergens present in the dish (empty array = safe). */
export function dishViolatesAllergens(
  dish: { allergens: readonly string[] },
  userAllergens: readonly Allergen[],
): Allergen[] {
  return userAllergens.filter((a) => dish.allergens.includes(a));
}

const stem = (w: string) => w.trim().toLowerCase().replace(/s$/, "");

/**
 * Unknown allergen words (e.g. "sesame") cannot be matched to the 7 canonical allergens, so be
 * conservative: a dish is blocked when its name or allergen list contains the word.
 * Returns the matching unknown words (empty = no match).
 */
export function dishMatchesUnknownAllergens(
  dish: { name: string; allergens: readonly string[] },
  unknownWords: readonly string[],
): string[] {
  const haystack = [dish.name, ...dish.allergens].map((s) => s.toLowerCase());
  return unknownWords.filter((w) => {
    const needle = stem(w);
    return needle.length > 0 && haystack.some((h) => h.includes(needle));
  });
}
