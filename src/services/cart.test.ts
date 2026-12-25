import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { users } from "../db/schema";
import { createEvalUser } from "./auth";
import { addToCart, addToCartInput, viewCart } from "./cart";
import type { Ctx, User } from "./context";
import { previewOrder } from "./orders";

let ctx: Ctx;
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, close } = await makeTestCtx()), 60_000);
afterAll(() => close());

const mkUser = async (p: Record<string, unknown> = {}): Promise<User> =>
  (await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru", ...p })).user;
const add = (u: User, dish_id: string, quantity?: number) => addToCart(ctx, u, addToCartInput.parse({ dish_id, quantity }));

// Dataset facts used below: D0001 veg 343 prep10 (R001 open, Bengaluru); D0002 nonveg 286 prep18 (R001);
// D0003 veg+jain, gluten+tree_nut (R001); D0610 nonveg (R025 Bengaluru, open); D0301 veg w/ peanut+gluten (R013, CLOSED).

describe("add_to_cart / view_cart", () => {
  it("adds a dish and view_cart shows lines, total and ETA {prep, travel, total}", async () => {
    const u = await mkUser();
    await add(u, "D0001", 2);
    const cart = await viewCart(ctx, u);
    expect(cart.restaurant?.id).toBe("R001");
    expect(cart.items).toEqual([
      expect.objectContaining({ dish_id: "D0001", quantity: 2, unit_price: 343, line_total: 686 }),
    ]);
    expect(cart.total).toBe(686);
    expect(cart.eta).toMatchObject({ prep: 10 });
    expect(cart.eta!.total).toBe(cart.eta!.prep + cart.eta!.travel);
    expect(cart.issues).toEqual([]);
  });

  it("adding the same dish again increments the quantity", async () => {
    const u = await mkUser();
    await add(u, "D0001", 1);
    await add(u, "D0001", 2);
    expect((await viewCart(ctx, u)).items[0]!.quantity).toBe(3);
  });

  it("cart ETA uses the MAX prep time of its items", async () => {
    const u = await mkUser();
    await add(u, "D0001"); // prep 10
    await add(u, "D0002"); // prep 18
    expect((await viewCart(ctx, u)).eta!.prep).toBe(18);
  });

  it("an empty cart views as empty with no ETA", async () => {
    const cart = await viewCart(ctx, await mkUser());
    expect(cart).toMatchObject({ restaurant: null, items: [], total: 0, eta: null });
  });

  it("blocks diet conflicts with DIET_CONFLICT and leaves the cart untouched", async () => {
    const u = await mkUser({ diet: "veg" });
    await expect(add(u, "D0002")).rejects.toMatchObject({ code: "DIET_CONFLICT" });
    expect((await viewCart(ctx, u)).items).toEqual([]);
  });

  it("blocks allergen conflicts with ALLERGEN_CONFLICT and names the allergen", async () => {
    const u = await mkUser({ allergens: ["gluten"] });
    await expect(add(u, "D0003")).rejects.toMatchObject({
      code: "ALLERGEN_CONFLICT",
      details: expect.objectContaining({ allergens: ["gluten"] }),
    });
  });

  it("blocks dishes whose NAME contains an unknown allergen word", async () => {
    const u = await mkUser({ allergens: ["chicken"] });
    expect(u.unknownAllergens).toEqual(["chicken"]);
    await expect(add(u, "D0002")).rejects.toMatchObject({
      code: "ALLERGEN_CONFLICT",
      details: expect.objectContaining({ unknown_allergens: ["chicken"] }),
    });
  });

  it("blocks closed restaurants with RESTAURANT_CLOSED", async () => {
    await expect(add(await mkUser(), "D0301")).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
  });

  it("one restaurant per cart: CART_RESTAURANT_MISMATCH, and the cart is unchanged", async () => {
    const u = await mkUser();
    await add(u, "D0001");
    await expect(add(u, "D0610")).rejects.toMatchObject({
      code: "CART_RESTAURANT_MISMATCH",
      details: expect.objectContaining({ cart_restaurant_id: "R001" }),
    });
    expect((await viewCart(ctx, u)).items.map((i) => i.dish_id)).toEqual(["D0001"]);
  });

  it("unknown dish -> NOT_FOUND; quantity must be 1..20", async () => {
    await expect(add(await mkUser(), "D9999")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(() => addToCartInput.parse({ dish_id: "D0001", quantity: 0 })).toThrow();
    expect(() => addToCartInput.parse({ dish_id: "D0001", quantity: 21 })).toThrow();
    expect(() => addToCartInput.parse({ dish_id: "nope" })).toThrow();
  });

  it("users never see each other's carts", async () => {
    const a = await mkUser();
    const b = await mkUser();
    await add(a, "D0001");
    expect((await viewCart(ctx, b)).items).toEqual([]);
    expect((await viewCart(ctx, a)).items).toHaveLength(1);
  });

  it("view_cart reports issues if a cart item stopped being safe (profile changed)", async () => {
    const { users } = await import("../db/schema");
    const { eq } = await import("drizzle-orm");
    const u = await mkUser();
    await add(u, "D0003");
    await ctx.db.update(users).set({ allergens: ["gluten"] }).where(eq(users.id, u.id));
    const fresh = (await ctx.db.select().from(users).where(eq(users.id, u.id)))[0]!;
    const cart = await viewCart(ctx, fresh);
    expect(cart.issues).toEqual([expect.objectContaining({ code: "ALLERGEN_CONFLICT", dish_id: "D0003" })]);
  });
});

describe("cart edits: set quantity, remove, replace cart (agent contract)", () => {
  const set = (u: User, dish_id: string, quantity: number, extra: Record<string, unknown> = {}) =>
    addToCart(ctx, u, addToCartInput.parse({ dish_id, quantity, mode: "set", ...extra }));
  const all: { id: string; restaurant_id: string; allergens: string[]; veg_type: string }[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
  // "Other restaurant" means another OPEN restaurant in the same city as the test user (Bengaluru): a user cannot order from another city.
  const open = new Set((JSON.parse(readFileSync("data/restaurants.json", "utf8")) as { id: string; is_open: boolean; city: string }[]).filter((r) => r.is_open && r.city === "Bengaluru").map((r) => r.id));
  const dishFromOtherRestaurant = (dishId: string) => all.find((d) => d.restaurant_id !== all.find((x) => x.id === dishId)!.restaurant_id && open.has(d.restaurant_id))!.id;
  const dishWithAllergen = (a: string) => all.find((d) => d.allergens.includes(a) && open.has(d.restaurant_id))!.id;
  const safeDishFor = (_u: User) => all.find((d) => !d.allergens.includes("dairy") && open.has(d.restaurant_id))!.id;

  it("old calls are unchanged: dish_id only, and dish_id + quantity, still add", async () => {
    const u = await mkUser();
    expect((await add(u, "D0001")).items[0]!.quantity).toBe(1);
    expect((await add(u, "D0001", 2)).items[0]!.quantity).toBe(3);
    expect(addToCartInput.parse({ dish_id: "D0001" })).toMatchObject({ quantity: 1, mode: "add", replace_cart: false });
  });

  it("mode 'set' makes the quantity absolute ('make it two')", async () => {
    const u = await mkUser();
    await add(u, "D0001", 5);
    expect((await set(u, "D0001", 2)).items[0]).toMatchObject({ dish_id: "D0001", quantity: 2 });
    expect((await set(u, "D0001", 2)).items[0]!.quantity).toBe(2); // idempotent
    expect((await set(u, "D0002", 3)).items.map((i) => [i.dish_id, i.quantity])).toEqual([["D0001", 2], ["D0002", 3]]);
  });

  it("mode 'set' with quantity 0 removes the dish; removing the last dish frees the restaurant", async () => {
    const u = await mkUser();
    await add(u, "D0001", 1);
    await add(u, "D0002", 1);
    expect((await set(u, "D0001", 0)).items.map((i) => i.dish_id)).toEqual(["D0002"]);
    expect((await set(u, "D0001", 0)).items).toHaveLength(1); // removing a dish that is not there is a no-op, not an error
    const empty = await set(u, "D0002", 0);
    expect(empty.items).toEqual([]);
    expect(empty.restaurant).toBeNull();
    const other = dishFromOtherRestaurant("D0001");
    expect((await add(u, other)).restaurant!.id).not.toBe("R001"); // a new restaurant is accepted once the cart is empty
  });

  it("removal is allowed even for a dish that became unsafe", async () => {
    const u = await mkUser();
    await add(u, "D0001");
    await ctx.db.update(users).set({ diet: "jain" }).where(eq(users.id, u.id)); // D0001 is not jain
    const jain = (await ctx.db.select().from(users).where(eq(users.id, u.id)))[0]!;
    expect((await addToCart(ctx, jain, addToCartInput.parse({ dish_id: "D0001", mode: "set", quantity: 0 }))).items).toEqual([]);
  });

  it("replace_cart clears the old restaurant and adds the new dish (switch restaurant)", async () => {
    const u = await mkUser();
    await add(u, "D0001", 2);
    const other = dishFromOtherRestaurant("D0001");
    await expect(add(u, other)).rejects.toMatchObject({ code: "CART_RESTAURANT_MISMATCH" });
    const c = await addToCart(ctx, u, addToCartInput.parse({ dish_id: other, quantity: 1, replace_cart: true }));
    expect(c.items.map((i) => i.dish_id)).toEqual([other]);
    expect(c.restaurant!.id).not.toBe("R001");
  });

  it("a refused add never clears the cart, even with replace_cart", async () => {
    const u = await mkUser({ allergens: ["dairy"] });
    await add(u, safeDishFor(u));
    const unsafe = dishWithAllergen("dairy");
    await expect(addToCart(ctx, u, addToCartInput.parse({ dish_id: unsafe, replace_cart: true }))).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
    expect((await viewCart(ctx, u)).items).toHaveLength(1);
  });

  it("validation: 'add' needs 1-20, 'set' allows 0-50, anything else is refused", () => {
    for (const bad of [{ quantity: 0 }, { quantity: 21 }, { quantity: -1 }, { quantity: 1.5 }, { mode: "set", quantity: 51 }, { mode: "append" }, { replace_cart: "yes" }]) {
      expect(() => addToCartInput.parse({ dish_id: "D0001", ...bad }), JSON.stringify(bad)).toThrow();
    }
    expect(() => addToCartInput.parse({ dish_id: "D0001", mode: "set", quantity: 0 })).not.toThrow();
    expect(() => addToCartInput.parse({ dish_id: "D0001", mode: "set", quantity: 50 })).not.toThrow();
  });

  it("a set above 50 is impossible and the cart is untouched on refusal", async () => {
    const u = await mkUser();
    await add(u, "D0001", 3);
    expect(() => addToCartInput.parse({ dish_id: "D0001", mode: "set", quantity: 51 })).toThrow();
    expect((await viewCart(ctx, u)).items[0]!.quantity).toBe(3);
  });
});

describe("a user orders only from restaurants in their own city (RESTAURANT_NOT_IN_CITY)", () => {
  // D0001 is in R001 (Bengaluru, open); D0610 is in R025 (Bengaluru); D0026 is in R002 (Mumbai).
  const MUMBAI_DISH = "D0026";
  // Profiles store a normalised city and reject unknown ones, so raw spellings (and a city outside the dataset, e.g. from old data) are
  // simulated by overriding the city on the in-memory user: the service must compare after normalising, exactly as search does.
  const withCity = async (city: string, base = "Bengaluru"): Promise<User> => ({ ...(await mkUser({ city: base })), city });

  it("same city: allowed", async () => {
    const u = await mkUser({ city: "Bengaluru" });
    expect((await add(u, "D0001")).items).toHaveLength(1);
  });

  it.each(["bengaluru", "BENGALURU", "  Bengaluru  ", "Bangalore", "bangalore", " BLR ", "Bengaluru   "])(
    "profile city %j is the same city as Bengaluru (case, spaces, aliases): allowed",
    async (city) => {
      const u = await withCity(city);
      expect((await add(u, "D0001")).items).toHaveLength(1);
    },
  );

  it("a real mismatch is refused with structured details, and the cart stays empty", async () => {
    const u = await mkUser({ city: "Bengaluru" });
    await expect(add(u, MUMBAI_DISH)).rejects.toMatchObject({
      code: "RESTAURANT_NOT_IN_CITY",
      details: { profile_city: "Bengaluru", restaurant_city: "Mumbai" },
    });
    expect((await viewCart(ctx, u)).items).toEqual([]);
  });

  it("a mismatch is refused even through an alias profile city (Bangalore user, Mumbai dish)", async () => {
    const u = await withCity("Bangalore");
    await expect(add(u, MUMBAI_DISH)).rejects.toMatchObject({ code: "RESTAURANT_NOT_IN_CITY", details: { profile_city: "Bangalore" } });
  });

  it("the other way round: a Mumbai user (alias 'Bombay') can order Mumbai but not Bengaluru", async () => {
    const u = await withCity("Bombay", "Mumbai");
    expect((await add(u, MUMBAI_DISH)).items).toHaveLength(1);
    await expect(add(u, "D0001", 1)).rejects.toMatchObject({ code: "RESTAURANT_NOT_IN_CITY" }); // refused (city is checked before the one-restaurant rule)
  });

  it("a profile city that is not a dataset city is NOT enforced (cannot be compared)", async () => {
    const u = await withCity("Atlantis");
    expect((await add(u, "D0001")).items).toHaveLength(1);
    const u2 = await withCity("Atlantis");
    expect((await add(u2, MUMBAI_DISH)).items).toHaveLength(1); // any dataset city is fine when the profile city cannot be compared
  });

  it("removing a dish is never blocked by the city rule", async () => {
    const u = await mkUser({ city: "Bengaluru" });
    await add(u, "D0001");
    await ctx.db.update(users).set({ city: "Mumbai" }).where(eq(users.id, u.id));
    const moved = { ...u, city: "Mumbai" };
    const c = await addToCart(ctx, moved, addToCartInput.parse({ dish_id: "D0001", mode: "set", quantity: 0 }));
    expect(c.items).toEqual([]);
  });

  it("preview_order re-checks the city: a user who moved city after filling the cart gets RESTAURANT_NOT_IN_CITY, not a preview", async () => {
    const u = await mkUser({ city: "Bengaluru" });
    await add(u, "D0001");
    await ctx.db.update(users).set({ city: "Mumbai" }).where(eq(users.id, u.id));
    await expect(previewOrder(ctx, { ...u, city: "Mumbai" })).rejects.toMatchObject({
      code: "RESTAURANT_NOT_IN_CITY",
      details: { profile_city: "Mumbai", restaurant_city: "Bengaluru" },
    });
  });
});
