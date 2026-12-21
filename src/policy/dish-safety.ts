import { type Allergen, dishMatchesUnknownAllergens, dishViolatesAllergens } from "./allergens";
import { type Diet, type DishDietInfo, isDishAllowedForDiet } from "./diet";

export type SafetyProfile = { diet: Diet; allergens: readonly Allergen[]; unknownAllergens: readonly string[] };
export type SafetyDish = DishDietInfo & { name: string; allergens: readonly string[] };

export type DishSafety = {
  safe: boolean;
  primaryCode: "ALLERGEN_CONFLICT" | "DIET_CONFLICT" | null;
  allergenConflicts: Allergen[];
  unknownAllergenMatches: string[];
  dietConflict: boolean;
};

/** Single source of truth for "can this user eat this dish". Used by search, menu and add_to_cart. */
export function evaluateDishSafety(profile: SafetyProfile, dish: SafetyDish): DishSafety {
  const allergenConflicts = dishViolatesAllergens(dish, profile.allergens);
  const unknownAllergenMatches = dishMatchesUnknownAllergens(dish, profile.unknownAllergens);
  const dietConflict = !isDishAllowedForDiet(profile.diet, dish);
  const allergenHit = allergenConflicts.length > 0 || unknownAllergenMatches.length > 0;
  return {
    safe: !allergenHit && !dietConflict,
    primaryCode: allergenHit ? "ALLERGEN_CONFLICT" : dietConflict ? "DIET_CONFLICT" : null,
    allergenConflicts,
    unknownAllergenMatches,
    dietConflict,
  };
}
