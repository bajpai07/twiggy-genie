import { describe, expect, it } from "vitest";
import { DIET_ORDER, dishDietLevel, isDishAllowedForDiet, normaliseDiet } from "./diet";

describe("diet hierarchy", () => {
  it("orders jain < veg < eggetarian < nonveg", () => {
    expect(DIET_ORDER).toEqual(["jain", "veg", "eggetarian", "nonveg"]);
  });

  it("maps dataset veg_type + jain_friendly to a diet level", () => {
    expect(dishDietLevel({ veg_type: "veg", jain_friendly: true })).toBe("jain");
    expect(dishDietLevel({ veg_type: "veg", jain_friendly: false })).toBe("veg");
    expect(dishDietLevel({ veg_type: "egg", jain_friendly: false })).toBe("eggetarian");
    expect(dishDietLevel({ veg_type: "nonveg", jain_friendly: false })).toBe("nonveg");
  });

  it("never treats egg/nonveg dishes as jain even if the flag is wrong", () => {
    expect(dishDietLevel({ veg_type: "nonveg", jain_friendly: true })).toBe("nonveg");
    expect(dishDietLevel({ veg_type: "egg", jain_friendly: true })).toBe("eggetarian");
  });

  it("allows a dish when its level is at or below the user's diet", () => {
    const jainDish = { veg_type: "veg", jain_friendly: true } as const;
    const vegDish = { veg_type: "veg", jain_friendly: false } as const;
    const eggDish = { veg_type: "egg", jain_friendly: false } as const;
    const meatDish = { veg_type: "nonveg", jain_friendly: false } as const;

    expect(isDishAllowedForDiet("jain", jainDish)).toBe(true);
    expect(isDishAllowedForDiet("jain", vegDish)).toBe(false);
    expect(isDishAllowedForDiet("veg", jainDish)).toBe(true);
    expect(isDishAllowedForDiet("veg", vegDish)).toBe(true);
    expect(isDishAllowedForDiet("veg", eggDish)).toBe(false);
    expect(isDishAllowedForDiet("eggetarian", eggDish)).toBe(true);
    expect(isDishAllowedForDiet("eggetarian", meatDish)).toBe(false);
    expect(isDishAllowedForDiet("nonveg", meatDish)).toBe(true);
    expect(isDishAllowedForDiet("nonveg", jainDish)).toBe(true);
  });

  it("normalises diet aliases and returns null for unknown words", () => {
    expect(normaliseDiet("Vegetarian")).toBe("veg");
    expect(normaliseDiet("non-veg")).toBe("nonveg");
    expect(normaliseDiet("non veg")).toBe("nonveg");
    expect(normaliseDiet("egg")).toBe("eggetarian");
    expect(normaliseDiet("JAIN")).toBe("jain");
    expect(normaliseDiet("keto")).toBeNull();
  });
});
