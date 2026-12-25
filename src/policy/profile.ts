import { type Allergen, normaliseAllergens } from "./allergens";
import { DEFAULT_CITY, type City, normaliseCity } from "./cities";
import { type Diet, normaliseDiet } from "./diet";

/** The largest per-user budget accepted (rupees). Orders are capped far lower (Rs 2000 without acknowledgement); this only keeps absurd numbers out of the database. */
export const MAX_BUDGET = 100_000;
export type NormalisedProfile = {
  diet: Diet;
  allergens: Allergen[];
  unknownAllergens: string[];
  city: string;
  budget: number | null;
  warnings: string[];
};

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * Lenient parser for /api/eval/token. It NEVER throws and never rejects: odd input is normalised,
 * and anything it cannot understand becomes a warning plus a conservative default
 * (diet -> veg, unknown allergens kept so dishes can be treated cautiously).
 */
export function normaliseProfileInput(input: unknown): NormalisedProfile {
  const raw = asRecord(input);
  const warnings: string[] = [];

  // diet
  let diet: Diet = "veg";
  if (raw.diet === undefined || raw.diet === null || raw.diet === "") {
    warnings.push("diet missing; defaulted to 'veg'");
  } else {
    const d = typeof raw.diet === "string" ? normaliseDiet(raw.diet) : null;
    if (d) diet = d;
    else warnings.push(`unrecognised diet ${JSON.stringify(raw.diet)}; defaulted to 'veg'`);
  }

  // allergens: array or delimited string
  let words: string[] = [];
  if (Array.isArray(raw.allergens)) {
    for (const w of raw.allergens) {
      if (typeof w === "string") words.push(w);
      else warnings.push(`ignored non-text allergen entry ${JSON.stringify(w)}`);
    }
  } else if (typeof raw.allergens === "string") {
    words = raw.allergens.split(/[,;/\n]|\band\b/i);
  } else if (raw.allergens !== undefined && raw.allergens !== null) {
    warnings.push("allergens should be a list or comma-separated text; none recorded");
  }
  const norm = normaliseAllergens(words);
  if (norm.unknown.length) {
    warnings.push(
      `unknown allergen(s) ${norm.unknown.map((u) => `'${u}'`).join(", ")}; kept and treated conservatively, ask the user what they mean`,
    );
  }

  // city
  let city: City | string = DEFAULT_CITY;
  if (typeof raw.city === "string" && raw.city.trim()) {
    const c = normaliseCity(raw.city);
    if (c) city = c;
    else warnings.push(`unknown city '${raw.city.trim()}'; defaulted to ${DEFAULT_CITY}`);
  } else {
    warnings.push(`city missing; defaulted to ${DEFAULT_CITY}`);
  }

  // budget (integer rupees); above MAX_BUDGET it is clamped, never rejected (this path never fails)
  let budget: number | null = null;
  if (raw.budget !== undefined && raw.budget !== null && raw.budget !== "") {
    const n = typeof raw.budget === "number" ? raw.budget : Number(String(raw.budget).replace(/[₹,\s]/g, ""));
    if (Number.isFinite(n) && n > 0) {
      budget = Math.round(n);
      if (budget > MAX_BUDGET) { warnings.push(`budget ${budget} is above the maximum; clamped to ${MAX_BUDGET}`); budget = MAX_BUDGET; }
    }
    else warnings.push(`invalid budget ${JSON.stringify(raw.budget)}; ignored`);
  }

  return { diet, allergens: norm.allergens, unknownAllergens: norm.unknown, city, budget, warnings };
}
