import { describe, expect, it } from "vitest";
import { normaliseProfileInput } from "./profile";

describe("normaliseProfileInput (never throws, never rejects)", () => {
  it("accepts diet aliases, case, spaces and hyphens", () => {
    for (const [raw, want] of [
      ["vegetarian", "veg"], ["Non-Veg", "nonveg"], ["NON VEG", "nonveg"], ["non_veg", "nonveg"],
      ["egg", "eggetarian"], ["  Jain ", "jain"], ["nonvegetarian", "nonveg"],
    ] as const) {
      expect(normaliseProfileInput({ diet: raw }).diet).toBe(want);
    }
  });

  it("unknown diet -> conservative 'veg' plus a warning", () => {
    const r = normaliseProfileInput({ diet: "keto" });
    expect(r.diet).toBe("veg");
    expect(r.warnings.join(" ")).toMatch(/keto/);
  });

  it("missing diet -> 'veg' plus a warning", () => {
    const r = normaliseProfileInput({});
    expect(r.diet).toBe("veg");
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it("normalises allergens (array or comma string, hyphens, 'nuts')", () => {
    expect(normaliseProfileInput({ allergens: ["Tree-Nut", " MILK"] }).allergens.sort()).toEqual(["dairy", "tree_nut"]);
    expect(normaliseProfileInput({ allergens: "peanut, soy; egg" }).allergens.sort()).toEqual(["egg", "peanut", "soy"]);
    expect(normaliseProfileInput({ allergens: ["nuts"] }).allergens.sort()).toEqual(["peanut", "tree_nut"]);
  });

  it("unknown allergens are kept and warned about, not dropped", () => {
    const r = normaliseProfileInput({ allergens: ["peanut", "sesame"] });
    expect(r.allergens).toEqual(["peanut"]);
    expect(r.unknownAllergens).toEqual(["sesame"]);
    expect(r.warnings.join(" ")).toMatch(/sesame/);
  });

  it("handles garbage types without throwing", () => {
    expect(() => normaliseProfileInput({ diet: 42, allergens: { a: 1 }, city: null, budget: "lots" })).not.toThrow();
    expect(() => normaliseProfileInput(null)).not.toThrow();
    expect(() => normaliseProfileInput("hello")).not.toThrow();
  });

  it("normalises city names and aliases", () => {
    expect(normaliseProfileInput({ city: " bangalore " }).city).toBe("Bengaluru");
    expect(normaliseProfileInput({ city: "MUMBAI" }).city).toBe("Mumbai");
    expect(normaliseProfileInput({ city: "New Delhi" }).city).toBe("Delhi");
  });

  it("unknown/missing city falls back to Bengaluru with a warning", () => {
    expect(normaliseProfileInput({ city: "Atlantis" }).city).toBe("Bengaluru");
    expect(normaliseProfileInput({ city: "Atlantis" }).warnings.join(" ")).toMatch(/Atlantis/);
    expect(normaliseProfileInput({}).city).toBe("Bengaluru");
  });

  it("budget: positive integer rupees, else null with a warning", () => {
    expect(normaliseProfileInput({ budget: 400 }).budget).toBe(400);
    expect(normaliseProfileInput({ budget: "350" }).budget).toBe(350);
    expect(normaliseProfileInput({ budget: 299.6 }).budget).toBe(300);
    expect(normaliseProfileInput({ budget: -5 }).budget).toBeNull();
    expect(normaliseProfileInput({ budget: "lots" }).budget).toBeNull();
    expect(normaliseProfileInput({ budget: "lots" }).warnings.length).toBeGreaterThan(0);
    expect(normaliseProfileInput({}).budget).toBeNull();
  });
});
