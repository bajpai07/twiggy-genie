import { describe, expect, it } from "vitest";
import { pickSwap } from "./swap";
import type { DishFact, Profile } from "./types";

const d = (o: Partial<DishFact> & { id: string }): DishFact => ({
  restaurant_id: "R001", name: o.id, price: 300, veg_type: "veg", jain_friendly: false, spice_level: 3, allergens: [], rating: 4, ...o,
});
const profile: Profile = { user_id: "u", city: "Pune", diet: "veg", allergens: ["peanut"], unknown_allergens: [], default_budget: null, address: null };
const current = d({ id: "D1", name: "Paneer Biryani", spice_level: 5, price: 300 });
const menu = [
  current,
  d({ id: "D2", name: "Veg Dum Biryani", spice_level: 2, price: 280 }),
  d({ id: "D3", name: "Dal Makhani", spice_level: 1, price: 290 }),
  d({ id: "D4", name: "Paneer Tikka Salad", spice_level: 1, price: 310, allergens: ["peanut"] }),
  d({ id: "D5", name: "Chicken Biryani", spice_level: 1, price: 300, veg_type: "nonveg" }),
  d({ id: "D6", name: "Paneer Butter Masala", spice_level: 2, price: 600 }),
  d({ id: "D7", name: "Paneer Kadai", spice_level: 5, price: 300 }),
  d({ id: "D8", name: "Other Restaurant Dish", spice_level: 1, price: 300, restaurant_id: "R002" }),
];
const base = { current, menu, inCart: new Set(["D1"]), profile, direction: "less_spicy" as const };

describe("pickSwap", () => {
  it("less_spicy: same restaurant, safe, lower spice, similar price, prefers a similar dish", () => {
    const r = pickSwap(base)!;
    expect(r.pick.id).toBe("D2"); // another biryani beats the dal
    expect(r.alternatives.map((x) => x.id)).toEqual(["D3"]);
  });
  it("never picks an allergen, diet, other-restaurant, same-spice, too-expensive or in-cart dish", () => {
    const ids = [r(base).pick.id, ...r(base).alternatives.map((x) => x.id)];
    for (const bad of ["D4", "D5", "D6", "D7", "D8", "D1"]) expect(ids).not.toContain(bad);
    function r(x: typeof base) { return pickSwap(x)!; }
  });
  it("skips dishes already in the cart", () => {
    expect(pickSwap({ ...base, inCart: new Set(["D1", "D2"]) })!.pick.id).toBe("D3");
  });
  it("cheaper: strictly cheaper, safe, same restaurant", () => {
    const r = pickSwap({ ...base, direction: "cheaper" })!;
    expect(r.pick.price).toBeLessThan(300);
    expect(["D2", "D3"]).toContain(r.pick.id);
  });
  it("widens the price band when nothing is within 30%", () => {
    const m = [current, d({ id: "D9", name: "Idli", spice_level: 1, price: 150 })];
    expect(pickSwap({ ...base, menu: m })!.pick.id).toBe("D9"); // 50% cheaper: inside the widened 60% band
  });
  it("returns null when nothing qualifies", () => {
    expect(pickSwap({ ...base, menu: [current, menu[3]!] })).toBeNull();
    expect(pickSwap({ ...base, direction: "cheaper", menu: [current, d({ id: "X", price: 400 })] })).toBeNull();
  });
  it("respects confirmed extra allergens and jain diet", () => {
    expect(pickSwap({ ...base, extraAllergens: ["dairy"], menu: [current, d({ id: "Z", name: "Paneer Soup", spice_level: 1, allergens: ["dairy"] })] })).toBeNull();
    expect(pickSwap({ ...base, profile: { ...profile, diet: "jain" } })).toBeNull(); // nothing in the menu is jain-friendly
  });
});
