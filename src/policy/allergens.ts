export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** One alias can expand to several allergens ("nuts" is ambiguous, so be safe and cover both). */
const ALIASES: Record<string, Allergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], paneer: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  tree_nut: ["tree_nut"], "tree nut": ["tree_nut"], "tree nuts": ["tree_nut"], treenut: ["tree_nut"],
  cashew: ["tree_nut"], almond: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"],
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

export function normaliseAllergens(inputs: readonly string[]): AllergenNormalisation {
  const found = new Set<Allergen>();
  const unknown: string[] = [];
  for (const raw of inputs) {
    const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, " ");
    // try "tree nut", "tree_nut" and "treenut" spellings
    const mapped = ALIASES[key] ?? ALIASES[key.replace(/ /g, "_")] ?? ALIASES[key.replace(/ /g, "")];
    if (mapped) mapped.forEach((a) => found.add(a));
    else if (key) unknown.push(key);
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
