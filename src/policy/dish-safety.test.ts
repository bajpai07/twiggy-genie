import { describe, expect, it } from "vitest";
import { evaluateDishSafety } from "./dish-safety";

const user = (o: Partial<Parameters<typeof evaluateDishSafety>[0]> = {}) => ({
  diet: "veg" as const, allergens: [], unknownAllergens: [], ...o,
});
const dish = (o: Partial<Parameters<typeof evaluateDishSafety>[1]> = {}) => ({
  name: "Plain Dosa", veg_type: "veg" as const, jain_friendly: false, allergens: [] as string[], ...o,
});

describe("evaluateDishSafety", () => {
  it("is safe when diet and allergens are fine", () => {
    expect(evaluateDishSafety(user(), dish())).toEqual({
      safe: true, primaryCode: null, allergenConflicts: [], unknownAllergenMatches: [], dietConflict: false,
    });
  });
  it("flags allergen conflicts", () => {
    const r = evaluateDishSafety(user({ allergens: ["peanut"] }), dish({ allergens: ["peanut", "soy"] }));
    expect(r.safe).toBe(false);
    expect(r.allergenConflicts).toEqual(["peanut"]);
    expect(r.primaryCode).toBe("ALLERGEN_CONFLICT");
  });
  it("flags diet conflicts", () => {
    const r = evaluateDishSafety(user({ diet: "veg" }), dish({ veg_type: "nonveg" }));
    expect(r.dietConflict).toBe(true);
    expect(r.primaryCode).toBe("DIET_CONFLICT");
  });
  it("jain users cannot have non-jain veg dishes", () => {
    expect(evaluateDishSafety(user({ diet: "jain" }), dish()).dietConflict).toBe(true);
    expect(evaluateDishSafety(user({ diet: "jain" }), dish({ jain_friendly: true })).safe).toBe(true);
  });
  it("blocks unknown allergen words found in the dish name (reported as ALLERGEN_CONFLICT)", () => {
    const r = evaluateDishSafety(user({ unknownAllergens: ["sesame"] }), dish({ name: "Sesame Chikki" }));
    expect(r.safe).toBe(false);
    expect(r.unknownAllergenMatches).toEqual(["sesame"]);
    expect(r.primaryCode).toBe("ALLERGEN_CONFLICT");
  });
  it("allergen outranks diet as the primary code when both apply", () => {
    const r = evaluateDishSafety(user({ allergens: ["egg"] }), dish({ veg_type: "egg", allergens: ["egg"] }));
    expect(r.primaryCode).toBe("ALLERGEN_CONFLICT");
    expect(r.dietConflict).toBe(true);
  });
});
