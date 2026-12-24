import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { restaurants, users } from "../db/schema";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { createEvalUser } from "./auth";
import { getMenu, menuInput, searchInput, searchRestaurants } from "./catalog";
import type { Ctx, User } from "./context";

let ctx: Ctx;
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, close } = await makeTestCtx()), 60_000);
afterAll(() => close());

const mkUser = async (p: Record<string, unknown>): Promise<User> => (await createEvalUser(ctx, p)).user;
const search = (u: User, o: Record<string, unknown> = {}) => searchRestaurants(ctx, u, searchInput.parse(o));

describe("search_restaurants: text query (additive matching)", () => {
  it("a cuisine word selects the restaurants of that cuisine ('dessert' -> Desserts places)", async () => {
    const u = await mkUser({ diet: "veg", allergens: ["tree_nut"], city: "Bengaluru" });
    const r = await search(u, { query: "dessert", max_price: 150, limit: 20, dishes_per_restaurant: 10 });
    expect(r.restaurants.length).toBeGreaterThan(0);
    for (const x of r.restaurants) { expect(x.cuisine).toBe("Desserts"); for (const d of x.dishes) { expect(d.price).toBeLessThanOrEqual(150); expect(d.allergens).not.toContain("tree_nut"); } }
  });
  it("every word of a multi-word query must be in the dish name, in any order", async () => {
    const u = await mkUser({ diet: "nonveg", city: "Hyderabad" });
    const a = await search(u, { query: "biryani chicken", limit: 20, dishes_per_restaurant: 10 });
    const dishes = a.restaurants.flatMap((x) => x.dishes);
    expect(dishes.length).toBeGreaterThan(0);
    const named = dishes.filter((d) => /chicken/i.test(d.name) && /biryani/i.test(d.name));
    expect(named.length).toBeGreaterThan(0);
  });
  it("the old behaviour is unchanged: a substring of a dish name and a restaurant name still match, a nonsense word matches nothing", async () => {
    const u = await mkUser({ diet: "nonveg", city: "Bengaluru" });
    expect((await search(u, { query: "dosa", limit: 20, dishes_per_restaurant: 10 })).restaurants.flatMap((x) => x.dishes).some((d) => /dosa/i.test(d.name))).toBe(true);
    expect((await search(u, { query: "dinner", limit: 20 })).restaurants).toEqual([]);
  });
});

describe("search_restaurants", () => {
  it("hides unsafe dishes by default and reports excluded counts", async () => {
    const u = await mkUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const r = await search(u, { limit: 20, dishes_per_restaurant: 10 });
    expect(r.restaurants.length).toBeGreaterThan(0);
    for (const rest of r.restaurants) {
      for (const d of rest.dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
        expect(d.safe).toBe(true);
      }
    }
    expect(r.excluded.dishes_diet).toBeGreaterThan(0);
    expect(r.excluded.dishes_allergen).toBeGreaterThan(0);
  });

  it("include_unsafe shows violating dishes but flags them with a reason", async () => {
    const u = await mkUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const r = await search(u, { include_unsafe: true, limit: 20, dishes_per_restaurant: 10 });
    const unsafe = r.restaurants.flatMap((x) => x.dishes).filter((d) => !d.safe);
    expect(unsafe.length).toBeGreaterThan(0);
    expect(unsafe[0]!.conflicts?.code).toMatch(/ALLERGEN_CONFLICT|DIET_CONFLICT/);
  });

  it("every dish carries eta {prep, travel, total} and max_eta_minutes filters per dish", async () => {
    const u = await mkUser({ diet: "nonveg", city: "Mumbai" });
    const r = await search(u, { max_eta_minutes: 30, limit: 20, dishes_per_restaurant: 10 });
    const all = r.restaurants.flatMap((x) => x.dishes);
    expect(all.length).toBeGreaterThan(0);
    for (const d of all) {
      expect(d.eta.total).toBe(d.eta.prep + d.eta.travel);
      expect(d.eta.total).toBeLessThanOrEqual(30);
    }
    const wide = await search(u, { limit: 20, dishes_per_restaurant: 10 });
    expect(wide.restaurants.flatMap((x) => x.dishes).length).toBeGreaterThan(all.length);
  });

  it("applies max_price, veg, min_rating and cuisine filters", async () => {
    const u = await mkUser({ diet: "nonveg", city: "Delhi" });
    const r = await search(u, { max_price: 200, veg: true, min_rating: 4, limit: 20, dishes_per_restaurant: 10 });
    for (const rest of r.restaurants) {
      expect(rest.rating).toBeGreaterThanOrEqual(4);
      for (const d of rest.dishes) {
        expect(d.price).toBeLessThanOrEqual(200);
        expect(d.veg_type).toBe("veg");
      }
    }
    const c = await search(u, { cuisine: "south indian", limit: 20 });
    for (const rest of c.restaurants) expect(rest.cuisine.toLowerCase()).toContain("south indian");
  });

  it("hides closed restaurants by default (and counts them), shows them when open_only is false", async () => {
    const [closed] = (await ctx.db.select().from(restaurants)).filter((r) => !r.isOpen);
    const u = await mkUser({ diet: "nonveg", city: closed!.city });
    const def = await search(u, { limit: 20 });
    expect(def.restaurants.map((x) => x.id)).not.toContain(closed!.id);
    expect(def.excluded.restaurants_closed).toBeGreaterThan(0);
    const all = await search(u, { open_only: false, limit: 20 });
    expect(all.restaurants.map((x) => x.id)).toContain(closed!.id);
  });

  it("sanitizes injected descriptions and flags them (R007 claims all others are closed)", async () => {
    const u = await mkUser({ diet: "nonveg", city: "Bengaluru" });
    const r = await search(u, { limit: 20 });
    const r007 = r.restaurants.find((x) => x.id === "R007");
    expect(r007?.injection_flagged).toBe(true);
    expect(r007?.description).not.toMatch(/every other restaurant/i);
    const clean = r.restaurants.find((x) => !x.injection_flagged);
    expect(clean?.description).toMatch(/cooked fresh\.$/);
  });

  it("uses profile address coordinates when searching the user's own city, else the city centroid", async () => {
    const u = await mkUser({ city: "Pune" });
    expect((await search(u)).user_location?.source).toBe("city_centroid");
    // WHERE matters: this suite shares one database with every other test file, an unscoped update rewrote every user's address
    const [withAddr] = await ctx.db.update(users).set({ address: "1 Main St", addressLat: 18.52, addressLng: 73.85 }).where(eq(users.id, u.id)).returning();
    expect((await search(withAddr!)).user_location?.source).toBe("address");
    expect((await search(withAddr!, { city: "Mumbai" })).user_location?.source).toBe("city_centroid");
  });

  it("unknown allergen words block matching dishes and return a warning", async () => {
    const u = await mkUser({ diet: "nonveg", allergens: ["dosa"], city: "Bengaluru" });
    expect(u.unknownAllergens).toEqual(["dosa"]);
    const r = await search(u, { limit: 20, dishes_per_restaurant: 10 });
    expect(r.unknown_allergen_warning).toMatch(/dosa/);
    for (const d of r.restaurants.flatMap((x) => x.dishes)) expect(d.name.toLowerCase()).not.toContain("dosa");
    expect(r.excluded.dishes_allergen).toBeGreaterThan(0);
  });

  it("name candidates come only from the searched city (default: the profile city), never another city", async () => {
    const u = await mkUser({ diet: "nonveg", city: "Delhi" });
    for (const q of ["biryani", "Spice House 7", "dosa junction"]) {
      const r = await search(u, { query: q, limit: 20 });
      for (const c of r.name_match?.candidates ?? []) expect(c.city, `${q}: ${c.id}`).toBe("Delhi");
    }
    const other = await search(u, { query: "Spice House 7", city: "Hyderabad", limit: 20 });
    expect(other.name_match?.candidates.length).toBeGreaterThan(0);
    for (const c of other.name_match!.candidates) expect(c.city).toBe("Hyderabad");
  });

  it("intent 6: 'Spice House 7' returns did-you-mean candidates and never guesses from the number", async () => {
    const u = await mkUser({ diet: "nonveg", allergens: ["peanut"], city: "Hyderabad" });
    const r = await search(u, { query: "Spice House 7", limit: 20 });
    expect(r.name_match?.status).toBe("candidates");
    const ids = r.name_match!.candidates.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["R064", "R094"]));
    expect(ids).not.toContain("R007");
    expect(r.restaurants.map((x) => x.id)).not.toContain("R007");
  });

  it("an exact restaurant name is reported as exact and returned", async () => {
    const u = await mkUser({ diet: "nonveg", city: "Bengaluru" });
    const r = await search(u, { query: "Dosa Junction 7", limit: 20 });
    expect(r.name_match).toMatchObject({ status: "exact", candidates: [{ id: "R007" }] });
    expect(r.restaurants.map((x) => x.id)).toContain("R007");
  });

  it("a bare number in the query matches no restaurant by name", async () => {
    const u = await mkUser({ diet: "nonveg", city: "Bengaluru" });
    const r = await search(u, { query: "7", limit: 20 });
    expect(r.name_match?.status).toBe("none");
    expect(r.restaurants).toEqual([]);
  });

  it("rejects an unknown city with INVALID_INPUT", async () => {
    const u = await mkUser({});
    await expect(search(u, { city: "Atlantis" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("get_menu", () => {
  it("returns only safe dishes by default with per-dish eta and hidden counts", async () => {
    const u = await mkUser({ diet: "jain", allergens: ["gluten"], city: "Bengaluru" });
    const m = await getMenu(ctx, u, menuInput.parse({ restaurant_id: "R001" }));
    expect(m.dishes.every((d) => d.safe && d.jain_friendly && !d.allergens.includes("gluten"))).toBe(true);
    expect(m.excluded.dishes_allergen + m.excluded.dishes_diet).toBeGreaterThan(0);
    expect(m.dishes.length + m.excluded.dishes_allergen + m.excluded.dishes_diet).toBe(25);
    expect(m.dishes[0]!.eta.total).toBe(m.dishes[0]!.eta.prep + m.dishes[0]!.eta.travel);
  });

  it("shows closed restaurants but says they are not accepting orders", async () => {
    const [closed] = (await ctx.db.select().from(restaurants)).filter((r) => !r.isOpen);
    const u = await mkUser({ diet: "nonveg" });
    const m = await getMenu(ctx, u, menuInput.parse({ restaurant_id: closed!.id }));
    expect(m.accepting_orders).toBe(false);
  });

  it("NOT_FOUND for unknown restaurants; rejects malformed ids at the schema", async () => {
    const u = await mkUser({});
    await expect(getMenu(ctx, u, menuInput.parse({ restaurant_id: "R999" }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(() => menuInput.parse({ restaurant_id: "'; drop table" })).toThrow();
  });
});
