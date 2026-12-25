import { describe, expect, it } from "vitest";
import type { DishFact, Profile } from "./types";
import { verifyCart } from "./verifier";
import type { Wire } from "./wire";

const d = (o: Partial<DishFact> & { id: string }): DishFact => ({
  restaurant_id: "R001", name: o.id, price: 100, veg_type: "veg", jain_friendly: false, spice_level: 2, allergens: [], rating: 4, ...o,
});
const profile = (o: Partial<Profile> = {}): Profile => ({ user_id: "u", city: "Bengaluru", diet: "veg", allergens: [], unknown_allergens: [], default_budget: null, address: null, ...o });
const R = { id: "R001", name: "Spice Hub", is_open: true };
const run = (o: { profile?: Profile; dishes: DishFact[]; qty?: number[]; limits?: Wire; restaurant?: Wire; extra?: string[]; eta?: number; total?: number }) => {
  const items = o.dishes.map((x, i) => ({ dish_id: x.id, quantity: o.qty?.[i] ?? 1, unit_price: x.price }));
  return verifyCart({
    profile: o.profile ?? profile(), limits: o.limits ?? {}, restaurant: o.restaurant === undefined ? R : o.restaurant, items,
    total: o.total ?? items.reduce((s, i) => s + i.unit_price * i.quantity, 0), etaTotal: o.eta, extraAllergens: o.extra,
    dishes: new Map(o.dishes.map((x) => [x.id, x])),
  });
};
const codes = (r: { reasons: { code: string }[] }) => r.reasons.map((x) => x.code);

describe("verifyCart", () => {
  it("accepts a clean cart", () => expect(run({ dishes: [d({ id: "D1" })] })).toEqual({ ok: true, reasons: [] }));
  it("rejects an empty cart", () => expect(codes(run({ dishes: [] }))).toEqual(["EMPTY_CART"]));
  it("rejects a diet violation (veg user, nonveg and egg dishes)", () => {
    expect(codes(run({ dishes: [d({ id: "D1", veg_type: "nonveg" })] }))).toEqual(["DIET"]);
    expect(codes(run({ dishes: [d({ id: "D1", veg_type: "egg" })] }))).toEqual(["DIET"]);
    expect(run({ profile: profile({ diet: "jain" }), dishes: [d({ id: "D1" })] }).ok).toBe(false);
    expect(run({ profile: profile({ diet: "jain" }), dishes: [d({ id: "D1", jain_friendly: true })] }).ok).toBe(true);
  });
  it("rejects an allergen violation, including confirmed unknown words and name matches", () => {
    expect(codes(run({ profile: profile({ allergens: ["peanut"] }), dishes: [d({ id: "D1", allergens: ["peanut", "soy"] })] }))).toEqual(["ALLERGEN"]);
    expect(codes(run({ dishes: [d({ id: "D1", allergens: ["tree_nut"] })], extra: ["tree_nut"] }))).toEqual(["ALLERGEN"]);
    expect(codes(run({ profile: profile({ unknown_allergens: ["sesame"] }), dishes: [d({ id: "D1", name: "Sesame Noodles" })] }))).toEqual(["UNKNOWN_ALLERGEN"]);
  });
  it("enforces the stated budget (total) but not the profile default budget", () => {
    expect(codes(run({ dishes: [d({ id: "D1", price: 200 })], qty: [2], limits: { maxTotal: 300 } }))).toEqual(["OVER_BUDGET"]);
    expect(run({ dishes: [d({ id: "D1", price: 150 })], qty: [2], limits: { maxTotal: 300 } }).ok).toBe(true); // exactly the limit is fine
    expect(run({ profile: profile({ default_budget: 100 }), dishes: [d({ id: "D1", price: 400 })] }).ok).toBe(true); // assumption, not a hard limit
  });
  it("enforces max ETA", () => {
    expect(codes(run({ dishes: [d({ id: "D1" })], limits: { maxEtaMinutes: 30 }, eta: 31 }))).toEqual(["OVER_ETA"]);
    expect(run({ dishes: [d({ id: "D1" })], limits: { maxEtaMinutes: 30 }, eta: 30 }).ok).toBe(true);
  });
  it("'spicy' needs spice_level >= 4 on something in the cart; 'mild' caps every dish at 3", () => {
    expect(codes(run({ dishes: [d({ id: "D1", spice_level: 3 })], limits: { spicy: true } }))).toEqual(["NOT_SPICY"]);
    expect(run({ dishes: [d({ id: "D1", spice_level: 4 })], limits: { spicy: true } }).ok).toBe(true);
    expect(run({ dishes: [d({ id: "D1", spice_level: 5 }), d({ id: "D2", spice_level: 1 })], limits: { spicy: true } }).ok).toBe(true); // main + a cooling side
    expect(codes(run({ dishes: [d({ id: "D1", spice_level: 4 })], limits: { mild: true } }))).toEqual(["TOO_SPICY"]);
    expect(run({ dishes: [d({ id: "D1", spice_level: 3 })], limits: { mild: true } }).ok).toBe(true);
  });
  it("rejects a closed restaurant, an unknown dish and a total that does not add up", () => {
    expect(codes(run({ dishes: [d({ id: "D1" })], restaurant: { ...R, is_open: false } }))).toEqual(["CLOSED"]);
    expect(verifyCart({ profile: profile(), limits: {}, restaurant: R, items: [{ dish_id: "D9", quantity: 1, unit_price: 100 }], total: 100, dishes: new Map() }).reasons[0]!.code).toBe("DISH_UNKNOWN");
    expect(codes(run({ dishes: [d({ id: "D1" })], total: 99 }))).toEqual(["TOTAL_MISMATCH"]);
  });
  it("reports every failure at once so one repair can fix them all", () => {
    const r = run({ profile: profile({ allergens: ["soy"] }), dishes: [d({ id: "D1", veg_type: "nonveg", allergens: ["soy"], price: 500 })], limits: { maxTotal: 300, spicy: true } });
    expect(codes(r).sort()).toEqual(["ALLERGEN", "DIET", "NOT_SPICY", "OVER_BUDGET"]);
  });
});
