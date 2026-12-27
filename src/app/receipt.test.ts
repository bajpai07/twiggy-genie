import { describe, expect, it } from "vitest";
import { renderPlaced, renderPreview, type PreviewView } from "../agent/render";
import { dishFit, parsePlaced, parsePreview } from "./receipt";

const base: PreviewView = {
  lang: "en", restaurant: "Biryani Express 31", items: [{ name: "Rasmalai (Large)", quantity: 2, line_total: 248 }], total: 248,
  eta: { prep: 15, travel: 24, total: 39 }, address: "12 Test Street, Bengaluru", city: "Bengaluru", defaultBudget: null, limits: {},
  highValue: false, alternatives: [],
};

describe("parsePreview reads the code-built summary", () => {
  it("English summary", () => {
    const r = parsePreview(renderPreview(base))!;
    expect(r.title).toBe("Here is your order from Biryani Express 31");
    expect(r.items).toEqual([{ qty: 2, name: "Rasmalai (Large)", line: 248 }]);
    expect(r.total).toBe(248);
    expect(r.eta).toEqual({ total: 39, prep: 15, travel: 24 });
    expect(r.delivery).toBe("Delivering to: 12 Test Street, Bengaluru");
    expect(r.question).toMatch(/^Shall I place this order/);
    expect(r.warning).toBeNull();
  });

  it("Hinglish summary, a note before the title, extras and the high-value warning", () => {
    const hi = parsePreview(renderPreview({ ...base, lang: "hi", note: "expired", total: 2400, items: [{ name: "Thali", quantity: 1, line_total: 2400 }], highValue: true, defaultBudget: 500, budgetWarning: { budget: 500, total: 2400 }, dropped: ["Lassi"] }))!;
    expect(hi.title).toBe("Biryani Express 31 se aapka order");
    expect(hi.notes).toHaveLength(1);
    expect(hi.total).toBe(2400);
    expect(hi.warning).toMatch(/Rs 2,400|2,400/);
    expect(hi.extras.length).toBeGreaterThan(0);
    expect(hi.question).toMatch(/confirm/);
  });

  it("a summary with no street address still parses", () => {
    const r = parsePreview(renderPreview({ ...base, address: null }))!;
    expect(r.delivery).toMatch(/^Delivering to your saved Bengaluru location/);
  });

  it("returns null for anything that is not a summary", () => {
    expect(parsePreview("Sorry, I did not catch that.")).toBeNull();
    expect(parsePreview("")).toBeNull();
    expect(parsePreview("Here is your order from X:\nno items here")).toBeNull();
  });
});

describe("parsePlaced", () => {
  it("English and Hinglish", () => {
    const en = parsePlaced(renderPlaced({ lang: "en", orderId: "ORD-123", restaurant: "Biryani Express 31", total: 248, etaMinutes: 39, cancelWindowSec: 75 }))!;
    expect(en).toMatchObject({ orderId: "ORD-123", restaurant: "Biryani Express 31", total: 248, eta: 39 });
    expect(en.rest).toMatch(/cancel/);
    const hi = parsePlaced(renderPlaced({ lang: "hi", orderId: "ORD-9", restaurant: "A - B", total: 1250, etaMinutes: 20, cancelWindowSec: 75 }))!;
    expect(hi).toMatchObject({ orderId: "ORD-9", total: 1250, eta: 20 });
  });
  it("null for other text", () => expect(parsePlaced("I could not place the order: x")).toBeNull());
});

describe("dishFit (display hint only)", () => {
  const veg = { diet: "veg", allergens: ["peanut"], unknown_allergens: [] };
  it("flags an allergen and a diet mismatch", () => {
    expect(dishFit({ veg_type: "veg", allergens: ["peanut", "dairy"] }, veg)).toEqual({ fits: false, why: ["peanut"] });
    expect(dishFit({ veg_type: "nonveg", allergens: [] }, veg).fits).toBe(false);
    expect(dishFit({ veg_type: "egg", allergens: [] }, veg).why).toEqual(["contains egg"]);
    expect(dishFit({ veg_type: "veg", jain_friendly: false, allergens: [] }, { ...veg, diet: "jain", allergens: [] }).why).toEqual(["not Jain"]);
  });
  it("fits only when nothing conflicts, and says nothing when an allergen word could not be mapped", () => {
    expect(dishFit({ veg_type: "veg", allergens: ["dairy"] }, veg).fits).toBe(true);
    expect(dishFit({ veg_type: "veg", allergens: [] }, { ...veg, unknown_allergens: ["sesame"] }).fits).toBeNull();
    expect(dishFit({ veg_type: "veg", allergens: [] }, null).fits).toBeNull();
  });
});
