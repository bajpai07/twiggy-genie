import type { Allergen } from "../policy/allergens";
import type { Diet } from "../policy/diet";
import { evaluateDishSafety } from "../policy/dish-safety";
import { type Limits, MILD_MAX } from "./limits";
import type { DishFact, Profile } from "./types";

export type SwapDirection = "less_spicy" | "cheaper" | "similar";

const words = (n: string) => new Set(n.toLowerCase().replace(/\(.*?\)/g, " ").split(/[^a-z]+/).filter((w) => w.length > 2));

/**
 * Picks a replacement for `current` from the same restaurant's menu: allergen and diet safe, not already in the cart,
 * price similar (+-30%, widened to +-60% when nothing fits), and in the requested direction.
 * Ranking: shares words with the current dish (a paneer biryani is replaced by another biryani/paneer dish first),
 * then closest price, then rating, then ETA, then id. Returns the pick plus up to 2 alternatives.
 */
export function pickSwap(input: {
  current: DishFact;
  menu: readonly DishFact[];
  inCart: ReadonlySet<string>;
  profile: Profile;
  extraAllergens?: readonly string[];
  limits?: Limits;
  direction: SwapDirection;
}): { pick: DishFact; alternatives: DishFact[] } | null {
  const { current, profile } = input;
  const allergens = [...new Set([...profile.allergens, ...(input.extraAllergens ?? [])])] as Allergen[];
  const own = words(current.name);
  const safe = input.menu.filter((d) => {
    if (d.id === current.id || input.inCart.has(d.id) || d.restaurant_id !== current.restaurant_id) return false;
    const s = evaluateDishSafety(
      { diet: profile.diet as Diet, allergens, unknownAllergens: profile.unknown_allergens },
      { name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens },
    );
    return s.safe;
  });
  const direct = (d: DishFact) => {
    if (input.direction === "less_spicy") return d.spice_level < current.spice_level && (!input.limits?.mild || d.spice_level <= MILD_MAX || d.spice_level < current.spice_level);
    if (input.direction === "cheaper") return d.price < current.price;
    return true;
  };
  const priced = (band: number) => safe.filter((d) => direct(d) && Math.abs(d.price - current.price) <= current.price * band);
  // cheaper does not need a price band (anything cheaper is fine), the others do
  const pool = input.direction === "cheaper" ? safe.filter(direct) : priced(0.3).length ? priced(0.3) : priced(0.6);
  if (pool.length === 0) return null;
  const overlap = (d: DishFact) => [...words(d.name)].filter((w) => own.has(w)).length;
  const ranked = [...pool].sort((a, b) =>
    overlap(b) - overlap(a) ||
    (input.direction === "cheaper" ? b.price - a.price : Math.abs(a.price - current.price) - Math.abs(b.price - current.price)) ||
    b.rating - a.rating || (a.eta?.total ?? 0) - (b.eta?.total ?? 0) || a.id.localeCompare(b.id));
  return { pick: ranked[0]!, alternatives: ranked.slice(1, 3) };
}
