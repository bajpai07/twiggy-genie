import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { createEvalUser } from "./auth";
import { addToCart, addToCartInput, viewCart } from "./cart";
import type { Ctx, User } from "./context";

let ctx: Ctx;
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, close } = await makeTestCtx()), 60_000);
afterAll(() => close());

const mkUser = async (p: Record<string, unknown> = {}): Promise<User> =>
  (await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru", ...p })).user;
const add = (u: User, dish_id: string, quantity?: number) => addToCart(ctx, u, addToCartInput.parse({ dish_id, quantity }));

// Dataset facts used below: D0001 veg 343 prep10 (R001 open, Bengaluru); D0002 nonveg 286 prep18 (R001);
// D0003 veg+jain, gluten+tree_nut (R001); D0026 nonveg (R002 Mumbai); D0301 veg w/ peanut+gluten (R013, CLOSED).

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
    await expect(add(u, "D0026")).rejects.toMatchObject({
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
