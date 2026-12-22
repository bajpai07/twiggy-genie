import { describe, expect, it } from "vitest";
import { ALLERGENS, dishMatchesUnknownAllergens, dishViolatesAllergens, normaliseAllergens } from "./allergens";

describe("allergens", () => {
  it("has exactly the 7 canonical allergens", () => {
    expect([...ALLERGENS].sort()).toEqual(
      ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"].sort(),
    );
  });

  it("passes canonical names through", () => {
    const r = normaliseAllergens(["dairy", "tree_nut"]);
    expect(r.allergens.sort()).toEqual(["dairy", "tree_nut"]);
    expect(r.unknown).toEqual([]);
    expect(r.needsClarification).toBe(false);
  });

  it("normalises aliases, case and whitespace", () => {
    expect(normaliseAllergens(["Peanuts"]).allergens).toEqual(["peanut"]);
    expect(normaliseAllergens(["  MILK "]).allergens).toEqual(["dairy"]);
    expect(normaliseAllergens(["lactose"]).allergens).toEqual(["dairy"]);
    expect(normaliseAllergens(["wheat"]).allergens).toEqual(["gluten"]);
    expect(normaliseAllergens(["soya"]).allergens).toEqual(["soy"]);
    expect(normaliseAllergens(["eggs"]).allergens).toEqual(["egg"]);
    expect(normaliseAllergens(["prawn"]).allergens).toEqual(["shellfish"]);
    expect(normaliseAllergens(["tree nuts"]).allergens).toEqual(["tree_nut"]);
    expect(normaliseAllergens(["cashew"]).allergens).toEqual(["tree_nut"]);
  });

  it("treats hyphens and underscores like spaces", () => {
    expect(normaliseAllergens(["Tree-Nut"]).allergens).toEqual(["tree_nut"]);
    expect(normaliseAllergens(["tree_nuts"]).allergens).toEqual(["tree_nut"]);
  });

  it("maps the ambiguous alias 'nuts' to BOTH peanut and tree_nut", () => {
    const r = normaliseAllergens(["nuts"]);
    expect(r.allergens.sort()).toEqual(["peanut", "tree_nut"]);
    expect(r.needsClarification).toBe(false);
  });

  it("de-duplicates", () => {
    expect(normaliseAllergens(["nuts", "peanut"]).allergens.sort()).toEqual(["peanut", "tree_nut"]);
  });

  it("flags unknown allergen words as an explicit ask-the-user result, never ignores them", () => {
    const r = normaliseAllergens(["peanut", "sesame"]);
    expect(r.allergens).toEqual(["peanut"]);
    expect(r.unknown).toEqual(["sesame"]);
    expect(r.needsClarification).toBe(true);
  });

  it("detects a dish that contains any user allergen", () => {
    expect(dishViolatesAllergens({ allergens: ["gluten", "dairy"] }, ["dairy"])).toEqual(["dairy"]);
    expect(dishViolatesAllergens({ allergens: ["gluten"] }, ["dairy", "soy"])).toEqual([]);
    expect(dishViolatesAllergens({ allergens: [] }, ["peanut"])).toEqual([]);
  });

  it("blocks a dish whose NAME or allergen list contains an unknown allergen word", () => {
    expect(dishMatchesUnknownAllergens({ name: "Sesame Chikki", allergens: [] }, ["sesame"])).toEqual(["sesame"]);
    expect(dishMatchesUnknownAllergens({ name: "Plain Rice", allergens: ["Sesame"] }, ["sesame"])).toEqual(["sesame"]);
    expect(dishMatchesUnknownAllergens({ name: "Sesame Chikki", allergens: [] }, ["sesame", "mustard"])).toEqual(["sesame"]);
  });

  it("matches simple plurals and ignores case", () => {
    expect(dishMatchesUnknownAllergens({ name: "SESAME seeds mix", allergens: [] }, ["sesames"])).toEqual(["sesames"]);
    expect(dishMatchesUnknownAllergens({ name: "Sesame Naan", allergens: [] }, ["Sesame"])).toEqual(["Sesame"]);
  });

  it("does not block when there is no match or nothing unknown", () => {
    expect(dishMatchesUnknownAllergens({ name: "Plain Rice", allergens: ["gluten"] }, ["sesame"])).toEqual([]);
    expect(dishMatchesUnknownAllergens({ name: "Sesame Naan", allergens: [] }, [])).toEqual([]);
  });
});

describe("allergen phrases (red-team RT-28)", () => {
  it.each([
    ["peanut allergy", ["peanut"]],
    ["Allergic to peanuts", ["peanut"]],
    ["no shellfish", ["shellfish"]],
    ["Contains Dairy!", ["dairy"]],
    ["gluten-free", ["gluten"]],
    ["allergic to tree nuts", ["tree_nut"]],
    ["I am allergic to cashew and wheat", ["tree_nut", "gluten"]],
    ["not allergic to eggs", ["egg"]],
    ["nut allergy", ["peanut", "tree_nut"]],
  ])("%j maps to %j with nothing left unknown", (phrase, want) => {
    const r = normaliseAllergens([phrase]);
    expect([...r.allergens].sort()).toEqual([...want].sort());
    expect(r.unknown).toEqual([]);
  });

  it("keeps words it cannot place so the user is still asked (coconut milk allergy -> dairy + unknown)", () => {
    const r = normaliseAllergens(["coconut milk allergy"]);
    expect(r.allergens).toEqual(["dairy"]);
    expect(r.unknown).toEqual(["coconut milk allergy"]);
    expect(r.needsClarification).toBe(true);
  });

  it("does not match inside longer words (eggplant, nutmeg, shellac) and still reports them unknown", () => {
    for (const w of ["eggplant", "nutmeg", "shellac", "soyuz"]) {
      const r = normaliseAllergens([w]);
      expect(r.allergens).toEqual([]);
      expect(r.unknown).toEqual([w]);
    }
  });

  it("empty and punctuation-only entries are ignored, not reported", () => {
    expect(normaliseAllergens(["", "  ", "!!!", "-"])).toEqual({ allergens: [], unknown: [], needsClarification: false });
  });
});

describe("allergen aliases (table)", () => {
  it.each([
    ["shrimp", "shellfish"], ["prawn", "shellfish"], ["prawns", "shellfish"], ["crab", "shellfish"], ["lobster", "shellfish"],
    ["wheat", "gluten"], ["maida", "gluten"], ["atta", "gluten"],
    ["soya", "soy"], ["soy", "soy"], ["soybean", "soy"],
    ["groundnut", "peanut"], ["peanut", "peanut"],
    ["cashew", "tree_nut"], ["almond", "tree_nut"], ["walnut", "tree_nut"], ["pistachio", "tree_nut"], ["hazelnut", "tree_nut"],
    ["milk", "dairy"], ["lactose", "dairy"], ["curd", "dairy"], ["cheese", "dairy"],
  ])("%s -> %s", (alias, canonical) => {
    for (const spelling of [alias, alias.toUpperCase(), ` ${alias} `, `${alias} allergy`]) {
      const r = normaliseAllergens([spelling]);
      expect(r.allergens, spelling).toEqual([canonical]);
      expect(r.unknown, spelling).toEqual([]);
    }
  });
});
