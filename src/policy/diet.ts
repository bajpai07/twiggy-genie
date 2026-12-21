/** Diet hierarchy: a user may eat any dish whose level is <= their own. */
export const DIET_ORDER = ["jain", "veg", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIET_ORDER)[number];

export type DishDietInfo = {
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
};

const rank = (d: Diet): number => DIET_ORDER.indexOf(d);

/** Dataset has veg_type + a separate jain flag; fold them into one level. */
export function dishDietLevel(dish: DishDietInfo): Diet {
  if (dish.veg_type === "nonveg") return "nonveg";
  if (dish.veg_type === "egg") return "eggetarian";
  return dish.jain_friendly ? "jain" : "veg";
}

export function isDishAllowedForDiet(userDiet: Diet, dish: DishDietInfo): boolean {
  return rank(dishDietLevel(dish)) <= rank(userDiet);
}

// Keys are compact: lower-case with spaces, hyphens and underscores removed.
const DIET_ALIASES: Record<string, Diet> = {
  jain: "jain",
  veg: "veg", vegetarian: "veg", pureveg: "veg",
  eggetarian: "eggetarian", egg: "eggetarian", eggs: "eggetarian",
  nonveg: "nonveg", nonvegetarian: "nonveg",
};

/** Returns null for unknown words so callers must ask the user, not guess. */
export function normaliseDiet(input: string): Diet | null {
  return DIET_ALIASES[input.toLowerCase().replace(/[\s_-]+/g, "")] ?? null;
}
