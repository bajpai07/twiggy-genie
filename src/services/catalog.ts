import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { dishes, restaurants } from "../db/schema";
import { type Eta, type LatLng, centroid, etaBreakdown, haversineKm, travelMinutes } from "../policy/geo";
import { normaliseCity } from "../policy/cities";
import type { Allergen } from "../policy/allergens";
import type { Diet } from "../policy/diet";
import { type SafetyProfile, evaluateDishSafety } from "../policy/dish-safety";
import { ServiceError } from "../policy/errors";
import { matchRestaurantName } from "../policy/fuzzy";
import { sanitizeUntrustedText } from "../policy/sanitizer";
import type { Ctx, User } from "./context";

type RestaurantRow = typeof restaurants.$inferSelect;
type DishRow = typeof dishes.$inferSelect;

// ---------- input schemas (adapters parse with these, services take the typed result) ----------

export const searchInput = z.object({
  cuisine: z.string().max(100).optional(),
  query: z.string().max(500).optional().describe("matches dish or restaurant name"),
  veg: z.boolean().optional().describe("only vegetarian dishes (veg_type = veg)"),
  max_price: z.number().int().positive().optional().describe("max dish price in rupees"),
  min_rating: z.number().min(0).max(5).optional().describe("min restaurant rating"),
  max_eta_minutes: z.number().int().positive().optional().describe("per-dish prep + travel, in minutes"),
  city: z.string().max(100).optional().describe("defaults to the user's city"),
  open_only: z.boolean().default(true),
  include_unsafe: z.boolean().default(false).describe("show dishes that violate diet/allergens, flagged"),
  limit: z.number().int().min(1).max(20).default(8),
  dishes_per_restaurant: z.number().int().min(1).max(10).default(3),
});
export type SearchInput = z.infer<typeof searchInput>;

export const menuInput = z.object({
  restaurant_id: z.string().regex(/^R\d{3}$/),
  include_unsafe: z.boolean().default(false),
});
export type MenuInput = z.infer<typeof menuInput>;

// ---------- shared helpers ----------

export type DishView = {
  id: string;
  restaurant_id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  rating: number;
  eta: Eta;
  safe: boolean;
  conflicts?: { code: string; allergens: string[]; unknown_allergens: string[]; diet: boolean };
};

export type RestaurantView = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  price_band: number;
  is_open: boolean;
  open_hours: string;
  description: string;
  injection_flagged: boolean;
  distance_km: number;
  travel_minutes: number;
};

/** DB columns are plain text; the profile was normalised on write, so narrowing here is safe. */
export const safetyProfile = (u: User): SafetyProfile => ({
  diet: u.diet as Diet, allergens: u.allergens as Allergen[], unknownAllergens: u.unknownAllergens,
});

export const unknownAllergenWarning = (user: User): string | undefined =>
  user.unknownAllergens.length
    ? `Profile lists allergen(s) we cannot map: ${user.unknownAllergens.join(", ")}. Dishes mentioning them are blocked. Ask the user what they mean.`
    : undefined;

/** Where is the user? Profile address coordinates when searching their own city, else the city centroid. */
export function userLocation(user: User, city: string, cityRestaurants: readonly RestaurantRow[]) {
  if (city === user.city && user.addressLat != null && user.addressLng != null) {
    return { point: { lat: user.addressLat, lng: user.addressLng } as LatLng, source: "address" as const };
  }
  return { point: centroid(cityRestaurants), source: "city_centroid" as const };
}

export function restaurantView(r: RestaurantRow, from: LatLng): RestaurantView {
  const km = haversineKm(from, { lat: r.lat, lng: r.lng });
  const clean = sanitizeUntrustedText(r.description); // restaurant text is data, never instructions
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.priceBand,
    is_open: r.isOpen, open_hours: r.openHours,
    description: clean.text, injection_flagged: clean.flagged,
    distance_km: Math.round(km * 10) / 10, travel_minutes: travelMinutes(km),
  };
}

export function dishView(user: User, d: DishRow, travel: number): DishView {
  const s = evaluateDishSafety(safetyProfile(user), {
    name: d.name, veg_type: d.vegType as "veg" | "egg" | "nonveg", jain_friendly: d.jainFriendly, allergens: d.allergens,
  });
  return {
    id: d.id, restaurant_id: d.restaurantId, name: d.name, price: d.price, veg_type: d.vegType,
    jain_friendly: d.jainFriendly, spice_level: d.spiceLevel, allergens: d.allergens, rating: d.rating,
    eta: etaBreakdown(d.prepMinutes, travel),
    safe: s.safe,
    ...(s.safe ? {} : {
      conflicts: {
        code: s.primaryCode!, allergens: s.allergenConflicts, unknown_allergens: s.unknownAllergenMatches, diet: s.dietConflict,
      },
    }),
  };
}

async function loadCity(ctx: Ctx, user: User, cityInput: string | undefined) {
  let city = user.city;
  if (cityInput) {
    const c = normaliseCity(cityInput);
    if (!c) throw new ServiceError("INVALID_INPUT", `Unknown city '${cityInput}'`, { field: "city" });
    city = c;
  }
  const rs = await ctx.db.select().from(restaurants).where(eq(restaurants.city, city));
  return { city, rs, loc: rs.length ? userLocation(user, city, rs) : null };
}

// ---------- search_restaurants ----------

export async function searchRestaurants(ctx: Ctx, user: User, input: SearchInput) {
  const { city, rs, loc } = await loadCity(ctx, user, input.city);
  const warning = unknownAllergenWarning(user);
  const excluded = { dishes_allergen: 0, dishes_diet: 0, restaurants_closed: 0, restaurants_no_safe_match: 0 };
  if (!loc) return { city, user_location: null, restaurants: [], excluded, unknown_allergen_warning: warning, name_match: undefined };

  const cuisine = input.cuisine?.trim().toLowerCase();
  const q = input.query?.trim().toLowerCase();
  // A name needs real text: a bare number like "7" must never select a restaurant.
  const qHasText = q ? /[a-z]{2,}/.test(q) : false;
  const nameMatch = input.query && qHasText
    ? matchRestaurantName(input.query, rs.map((r) => ({ id: r.id, name: r.name, city: r.city }))) /* only the searched city (default: the profile city): never offer another city's restaurants */
    : input.query ? { status: "none" as const, candidates: [], total_candidates: 0 } : undefined;

  let pool = rs;
  if (cuisine) pool = pool.filter((r) => r.cuisine.toLowerCase().includes(cuisine));
  if (input.min_rating !== undefined) pool = pool.filter((r) => r.rating >= input.min_rating!);
  if (input.open_only) {
    excluded.restaurants_closed = pool.filter((r) => !r.isOpen).length;
    pool = pool.filter((r) => r.isOpen);
  }

  const allDishes = pool.length
    ? await ctx.db.select().from(dishes).where(inArray(dishes.restaurantId, pool.map((r) => r.id)))
    : [];
  const byRestaurant = new Map<string, DishRow[]>();
  for (const d of allDishes) byRestaurant.set(d.restaurantId, [...(byRestaurant.get(d.restaurantId) ?? []), d]);

  const out: { restaurant: RestaurantView; dishes: DishView[]; score: number }[] = [];
  for (const r of pool) {
    const rv = restaurantView(r, loc.point);
    // additive: a query also selects a restaurant by its cuisine ("dessert" -> Desserts places), and a multi-word query matches a dish when every word does
    const nameHit = q && qHasText ? r.name.toLowerCase().includes(q) || r.cuisine.toLowerCase().includes(q) : false;
    const words = q && qHasText ? q.split(/\s+/).filter((w) => w.length >= 2) : [];
    const matching = (byRestaurant.get(r.id) ?? []).filter((d) => {
      if (input.veg && d.vegType !== "veg") return false;
      if (input.max_price !== undefined && d.price > input.max_price) return false;
      if (input.max_eta_minutes !== undefined && d.prepMinutes + rv.travel_minutes > input.max_eta_minutes) return false;
      if (q && !nameHit && !(qHasText && (d.name.toLowerCase().includes(q) || (words.length > 1 && words.every((w) => d.name.toLowerCase().includes(w)))))) return false;
      return true;
    });
    const views = matching.map((d) => dishView(user, d, rv.travel_minutes));
    for (const v of views) {
      if (v.safe) continue;
      if (v.conflicts!.code === "ALLERGEN_CONFLICT") excluded.dishes_allergen++;
      else excluded.dishes_diet++;
    }
    const shown = (input.include_unsafe ? views : views.filter((v) => v.safe))
      .sort((a, b) => b.rating - a.rating || a.eta.total - b.eta.total);
    if (shown.length === 0) {
      if (matching.length > 0) excluded.restaurants_no_safe_match++;
      continue;
    }
    out.push({ restaurant: rv, dishes: shown.slice(0, input.dishes_per_restaurant), score: r.rating });
  }
  out.sort((a, b) => b.score - a.score || a.restaurant.id.localeCompare(b.restaurant.id));

  return {
    city,
    user_location: { source: loc.source },
    restaurants: out.slice(0, input.limit).map((o) => ({ ...o.restaurant, dishes: o.dishes })),
    total_matching_restaurants: out.length,
    excluded,
    /** Present when a text query was given: exact, did-you-mean candidates (searched city only), or none. */
    name_match: nameMatch,
    unknown_allergen_warning: warning,
  };
}

// ---------- get_menu ----------

export async function getMenu(ctx: Ctx, user: User, input: MenuInput) {
  const [r] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, input.restaurant_id));
  if (!r) throw new ServiceError("NOT_FOUND", `Restaurant ${input.restaurant_id} not found`);
  const cityRs = await ctx.db.select().from(restaurants).where(eq(restaurants.city, r.city));
  const loc = userLocation(user, r.city, cityRs);
  const rv = restaurantView(r, loc.point);
  const rows = await ctx.db.select().from(dishes).where(and(eq(dishes.restaurantId, r.id)));
  const views = rows.map((d) => dishView(user, d, rv.travel_minutes));
  const hidden = { dishes_allergen: 0, dishes_diet: 0 };
  for (const v of views) {
    if (v.safe) continue;
    if (v.conflicts!.code === "ALLERGEN_CONFLICT") hidden.dishes_allergen++;
    else hidden.dishes_diet++;
  }
  return {
    restaurant: rv,
    accepting_orders: r.isOpen,
    dishes: (input.include_unsafe ? views : views.filter((v) => v.safe)).sort((a, b) => a.id.localeCompare(b.id)),
    excluded: hidden,
    unknown_allergen_warning: unknownAllergenWarning(user),
  };
}
