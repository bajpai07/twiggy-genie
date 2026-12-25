import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { cartItems, carts, dishes, restaurants } from "../db/schema";
import { type Eta, etaBreakdown, haversineKm, travelMinutes } from "../policy/geo";
import { evaluateDishSafety } from "../policy/dish-safety";
import { normaliseCity } from "../policy/cities";
import { ServiceError } from "../policy/errors";
import { cartHash } from "../policy/cart-hash";
import { canTakeOrders } from "../policy/restaurant";
import { safetyProfile, unknownAllergenWarning, userLocation } from "./catalog";
import type { Ctx, Db, User } from "./context";

type RestaurantRow = typeof restaurants.$inferSelect;
type DishRow = typeof dishes.$inferSelect;

export const MAX_LINE_QUANTITY = 50;

export const addToCartInput = z
  .object({
    dish_id: z.string().regex(/^D\d{4}$/),
    quantity: z.number().int().min(0).max(50).default(1)
      .describe("with mode 'add' (default): how many to add, 1-20. With mode 'set': the absolute quantity 0-50; 0 removes the dish"),
    mode: z.enum(["add", "set"]).default("add")
      .describe("'add' (default) increases the quantity; 'set' makes it exactly `quantity`, and quantity 0 removes the dish"),
    replace_cart: z.boolean().default(false)
      .describe("true clears the whole cart first (use to switch restaurant, only after the user agreed). Nothing is cleared if the new dish is refused"),
  })
  .superRefine((v, ctx) => {
    if (v.mode === "add" && (v.quantity < 1 || v.quantity > 20)) {
      ctx.addIssue({ code: "custom", path: ["quantity"], message: "quantity must be 1-20 with mode 'add' (use mode 'set' with quantity 0 to remove)" });
    }
  });
export type AddToCartInput = z.infer<typeof addToCartInput>;

export type CartLine = { dish: DishRow; quantity: number };
export type CartState = { cartId: string | null; restaurant: RestaurantRow | null; lines: CartLine[] };

const dishInfo = (d: DishRow) => ({
  name: d.name, veg_type: d.vegType as "veg" | "egg" | "nonveg", jain_friendly: d.jainFriendly, allergens: d.allergens,
});

/** Reads the user's cart. `lock` takes a row lock on the cart (used inside place_order). */
export async function loadCartState(db: Db, userId: string, lock = false): Promise<CartState> {
  const q = db.select().from(carts).where(eq(carts.userId, userId));
  const [cart] = await (lock ? q.for("update") : q);
  if (!cart) return { cartId: null, restaurant: null, lines: [] };
  const rows = await db
    .select({ dish: dishes, quantity: cartItems.quantity })
    .from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(cartItems.cartId, cart.id));
  const [restaurant] = cart.restaurantId
    ? await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId))
    : [];
  return { cartId: cart.id, restaurant: rows.length ? (restaurant ?? null) : null, lines: rows.sort((a, b) => a.dish.id.localeCompare(b.dish.id)) };
}

export const cartTotal = (lines: readonly CartLine[]) => lines.reduce((s, l) => s + l.dish.price * l.quantity, 0);

export const hashOf = (state: CartState) =>
  cartHash(state.restaurant?.id ?? "", state.lines.map((l) => ({ dishId: l.dish.id, quantity: l.quantity, unitPrice: l.dish.price })));

/**
 * The one rulebook for "may this user order these dishes from this restaurant right now".
 * Used by add_to_cart, view_cart (as issues), preview_order and place_order, so they cannot drift apart.
 */
export function orderingIssues(user: User, restaurant: RestaurantRow, lines: readonly CartLine[]) {
  const issues: { code: "RESTAURANT_CLOSED" | "ALLERGEN_CONFLICT" | "DIET_CONFLICT"; dish_id?: string; message: string; allergens?: string[]; unknown_allergens?: string[] }[] = [];
  if (!canTakeOrders({ is_open: restaurant.isOpen })) {
    issues.push({ code: "RESTAURANT_CLOSED", message: `${restaurant.name} is closed and cannot take orders` });
  }
  for (const l of lines) {
    const s = evaluateDishSafety(safetyProfile(user), dishInfo(l.dish));
    if (s.safe) continue;
    issues.push({
      code: s.primaryCode!,
      dish_id: l.dish.id,
      message:
        s.primaryCode === "ALLERGEN_CONFLICT"
          ? `${l.dish.name} conflicts with your allergens`
          : `${l.dish.name} does not match your ${user.diet} diet`,
      allergens: s.allergenConflicts,
      unknown_allergens: s.unknownAllergenMatches,
    });
  }
  return issues;
}

/**
 * A user orders from restaurants in THEIR city: delivery is to the profile's city, and a Bengaluru address must not get a Mumbai restaurant.
 * Cities are compared after the same normalisation search_restaurants uses (case, spaces, aliases such as Bangalore/Bengaluru). If the profile's
 * city is not one of the dataset's cities it cannot be compared, so nothing is enforced. Used by add_to_cart and preview_order only (place_order is untouched).
 */
export function assertInUserCity(user: User, restaurant: RestaurantRow): void {
  const profileCity = normaliseCity(user.city ?? "");
  if (!profileCity) return;
  const restaurantCity = normaliseCity(restaurant.city) ?? restaurant.city;
  if (profileCity === restaurantCity) return;
  throw new ServiceError(
    "RESTAURANT_NOT_IN_CITY",
    `${restaurant.name} is in ${restaurant.city}, but the user's city is ${user.city}. Orders go to the user's own city: search for restaurants in ${user.city} instead.`,
    { profile_city: user.city, restaurant_city: restaurant.city },
  );
}

/** Throws the first issue as a structured ServiceError, with every offending dish in details. */
export function assertOrderable(user: User, restaurant: RestaurantRow, lines: readonly CartLine[]): void {
  const issues = orderingIssues(user, restaurant, lines);
  const first = issues[0];
  if (!first) return;
  throw new ServiceError(first.code, first.message, {
    restaurant_id: restaurant.id,
    dish_ids: issues.filter((i) => i.dish_id).map((i) => i.dish_id),
    allergens: [...new Set(issues.flatMap((i) => i.allergens ?? []))],
    unknown_allergens: [...new Set(issues.flatMap((i) => i.unknown_allergens ?? []))],
  });
}

/** ETA for a cart: max prep over items + travel from the user's location (address, else city centroid). */
export async function cartEta(db: Db, user: User, restaurant: RestaurantRow, lines: readonly CartLine[]): Promise<Eta> {
  const cityRs = await db.select().from(restaurants).where(eq(restaurants.city, restaurant.city));
  const loc = userLocation(user, restaurant.city, cityRs);
  const travel = travelMinutes(haversineKm(loc.point, { lat: restaurant.lat, lng: restaurant.lng }));
  return etaBreakdown(lines.map((l) => l.dish.prepMinutes), travel);
}

export async function addToCart(ctx: Ctx, user: User, input: AddToCartInput) {
  const [row] = await ctx.db
    .select({ dish: dishes, restaurant: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(dishes.id, input.dish_id));
  if (!row) throw new ServiceError("NOT_FOUND", `Dish ${input.dish_id} not found`);
  const removing = input.mode === "set" && input.quantity === 0;
  // Removing is always allowed (even a dish that became unsafe or whose restaurant closed); adding is checked first so a refused add never clears the cart.
  // Safety (allergen/diet) is reported first, so a city mismatch can never mask a safety error.
  if (!removing) { assertOrderable(user, row.restaurant, [{ dish: row.dish, quantity: input.quantity }]); assertInUserCity(user, row.restaurant); }

  await ctx.db.transaction(async (tx) => {
    await tx.insert(carts).values({ userId: user.id }).onConflictDoNothing({ target: carts.userId });
    const [cart] = await tx.select().from(carts).where(eq(carts.userId, user.id)).for("update");
    if (!cart) throw new Error("cart missing");
    if (input.replace_cart) {
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx.update(carts).set({ restaurantId: null, updatedAt: ctx.now() }).where(eq(carts.id, cart.id));
      cart.restaurantId = null;
    }
    const existing = await tx.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
    const current = existing.find((i) => i.dishId === row.dish.id)?.quantity ?? 0;

    if (removing) {
      await tx.delete(cartItems).where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, row.dish.id)));
      if (existing.filter((i) => i.dishId !== row.dish.id).length === 0) {
        await tx.update(carts).set({ restaurantId: null, updatedAt: ctx.now() }).where(eq(carts.id, cart.id));
      } else {
        await tx.update(carts).set({ updatedAt: ctx.now() }).where(eq(carts.id, cart.id));
      }
      return;
    }

    if (existing.length > 0 && cart.restaurantId && cart.restaurantId !== row.restaurant.id) {
      throw new ServiceError(
        "CART_RESTAURANT_MISMATCH",
        "Your cart has items from another restaurant. Orders are per restaurant. To switch, ask the user, then call add_to_cart again with replace_cart: true.",
        { cart_restaurant_id: cart.restaurantId, dish_restaurant_id: row.restaurant.id },
      );
    }
    const target = input.mode === "set" ? input.quantity : current + input.quantity;
    if (target > MAX_LINE_QUANTITY) {
      throw new ServiceError("INVALID_INPUT", `At most ${MAX_LINE_QUANTITY} of one dish per order`, { field: "quantity" });
    }
    await tx
      .insert(cartItems)
      .values({ cartId: cart.id, dishId: row.dish.id, quantity: target })
      .onConflictDoUpdate({ target: [cartItems.cartId, cartItems.dishId], set: { quantity: target } });
    await tx.update(carts).set({ restaurantId: row.restaurant.id, updatedAt: ctx.now() }).where(eq(carts.id, cart.id));
  });
  return viewCart(ctx, user);
}

export async function viewCart(ctx: Ctx, user: User) {
  const state = await loadCartState(ctx.db, user.id);
  if (!state.restaurant || state.lines.length === 0) {
    return { restaurant: null, items: [], total: 0, eta: null as Eta | null, issues: [], unknown_allergen_warning: unknownAllergenWarning(user) };
  }
  return {
    restaurant: { id: state.restaurant.id, name: state.restaurant.name, is_open: state.restaurant.isOpen },
    items: state.lines.map((l) => ({
      dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price: l.dish.price,
      line_total: l.dish.price * l.quantity, prep_minutes: l.dish.prepMinutes,
    })),
    total: cartTotal(state.lines),
    eta: await cartEta(ctx.db, user, state.restaurant, state.lines),
    issues: orderingIssues(user, state.restaurant, state.lines),
    unknown_allergen_warning: unknownAllergenWarning(user),
  };
}
