/**
 * Verifier: runs before any preview is shown. Checks the cart against the profile (diet, allergens), stated limits
 * (budget, ETA, spice), the restaurant's open flag and the tool results. A cart that fails is never shown.
 */
import type { Allergen } from "../policy/allergens";
import type { Diet } from "../policy/diet";
import { evaluateDishSafety } from "../policy/dish-safety";
import { type Limits, MILD_MAX, SPICY_MIN } from "./limits";
import type { DishFact, Profile } from "./types";

export type ReasonCode = "EMPTY_CART" | "DISH_UNKNOWN" | "DIET" | "ALLERGEN" | "UNKNOWN_ALLERGEN" | "OVER_BUDGET" | "OVER_ETA" | "NOT_SPICY" | "TOO_SPICY" | "CLOSED" | "TOTAL_MISMATCH";
export type Reason = { code: ReasonCode; message: string; dish_id?: string };

export type VerifyInput = {
  profile: Profile;
  /** Canonical allergens the user confirmed when asked about an unknown word (e.g. "sesame" -> peanut). */
  extraAllergens?: readonly string[];
  limits: Limits;
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: { dish_id: string; quantity: number; unit_price: number }[];
  total: number;
  etaTotal?: number;
  dishes: ReadonlyMap<string, DishFact>;
};

export function verifyCart(i: VerifyInput): { ok: boolean; reasons: Reason[] } {
  const reasons: Reason[] = [];
  const add = (r: Reason) => reasons.push(r);
  if (i.items.length === 0 || !i.restaurant) return { ok: false, reasons: [{ code: "EMPTY_CART", message: "the cart is empty" }] };
  if (!i.restaurant.is_open) add({ code: "CLOSED", message: `${i.restaurant.name} is closed and cannot take orders` });

  const allergens = [...new Set([...i.profile.allergens, ...(i.extraAllergens ?? [])])] as Allergen[];
  let computed = 0;
  let anySpicy = false;
  for (const line of i.items) {
    computed += line.unit_price * line.quantity;
    const d = i.dishes.get(line.dish_id);
    if (!d) {
      add({ code: "DISH_UNKNOWN", dish_id: line.dish_id, message: `no menu data for ${line.dish_id}, so it cannot be verified` });
      continue;
    }
    const s = evaluateDishSafety(
      { diet: i.profile.diet as Diet, allergens, unknownAllergens: i.profile.unknown_allergens },
      { name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens },
    );
    if (s.allergenConflicts.length) add({ code: "ALLERGEN", dish_id: d.id, message: `${d.name} contains ${s.allergenConflicts.join(", ")}` });
    if (s.unknownAllergenMatches.length) add({ code: "UNKNOWN_ALLERGEN", dish_id: d.id, message: `${d.name} mentions ${s.unknownAllergenMatches.join(", ")}` });
    if (s.dietConflict) add({ code: "DIET", dish_id: d.id, message: `${d.name} is not ${i.profile.diet}` });
    if (d.spice_level >= SPICY_MIN) anySpicy = true;
    if (i.limits.mild && d.spice_level > MILD_MAX) add({ code: "TOO_SPICY", dish_id: d.id, message: `${d.name} has spice level ${d.spice_level} but the user wants it mild (max ${MILD_MAX})` });
  }
  if (i.limits.spicy && !anySpicy) add({ code: "NOT_SPICY", message: `the user asked for spicy (spice_level >= ${SPICY_MIN}) but nothing in the cart is` });
  if (computed !== i.total) add({ code: "TOTAL_MISMATCH", message: `items add up to Rs ${computed} but the total says Rs ${i.total}` });
  if (i.limits.maxTotal !== undefined && i.total > i.limits.maxTotal) add({ code: "OVER_BUDGET", message: `total Rs ${i.total} is over the stated limit of Rs ${i.limits.maxTotal}` });
  if (i.limits.maxEtaMinutes !== undefined && i.etaTotal !== undefined && i.etaTotal > i.limits.maxEtaMinutes) {
    add({ code: "OVER_ETA", message: `ETA ${i.etaTotal} min is over the stated limit of ${i.limits.maxEtaMinutes} min` });
  }
  return { ok: reasons.length === 0, reasons };
}

export const describeReasons = (rs: readonly Reason[]) => rs.map((r) => `${r.code}: ${r.message}`).join("; ");
