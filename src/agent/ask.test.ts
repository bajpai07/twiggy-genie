import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Diet, isDishAllowedForDiet } from "../policy/diet";
import {
  SUGGESTIONS, buildOptions, countQuestions, daypart, isBrowseOnly, isContextlessReference, isTargetless, oneQuestion, questionCandidates, questionNoContext, questionNoTarget,
  questionRelaxation, questionSwitchRestaurant, questionUnknownAllergen, usualFrom,
} from "./ask";
import type { PastOrder } from "./types";

const dishes: { name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean }[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
const IST = (h: number, m = 0) => new Date(Date.UTC(2031, 0, 5, h, m) - 5.5 * 3600_000); // a clock time in India

describe("isTargetless (ASK: no target)", () => {
  it.each(["something nice", "Something nice", "kuch accha", "surprise me", "I am hungry", "order food", "anything", "koi bhi", "bhookh lagi hai", "something good please", "hello", "Hi!", "hey there", "namaste", "good evening", "thanks", "what can you do?"])("%j has no target", (t) =>
    expect(isTargetless(t)).toBe(true));
  it.each([
    "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian", "get me a light jain lunch", "I want prawn curry", "a dessert under 150",
    "chicken biryani for two", "order from Spice House 7, whatever they recommend", "paneer wala kuch kam spicy", "something sweet", "kuch teekha", "chinese food, I am allergic to soy",
    "order 10 paneer biryanis for the office", "I am hungry for biryani", "food from R012", "hello, I want a paneer biryani", "hi order idli",
  ])("%j has a target (ACT)", (t) => expect(isTargetless(t)).toBe(false));
});

describe("isContextlessReference (ASK: reference with no context)", () => {
  const empty = { cartItems: 0, shownDishes: 0, hasHistory: false };
  it.each(["make it two", "Make it 2", "add one more", "another one", "same again", "remove it", "make that three", "isko do kar do", "do kar do", "twice"])("%j with nothing to refer to -> ask", (t) =>
    expect(isContextlessReference(t, empty)).toBe(true));
  it("with a cart, or dishes just shown, the reference has context -> act", () => {
    expect(isContextlessReference("make it two", { ...empty, cartItems: 1 })).toBe(false);
    expect(isContextlessReference("make it two", { ...empty, shownDishes: 3 })).toBe(false);
  });
  it("'same again' resolves through past orders", () => {
    expect(isContextlessReference("same again", { ...empty, hasHistory: true })).toBe(false);
    expect(isContextlessReference("make it two", { ...empty, hasHistory: true })).toBe(true);
  });
  it("ordinary requests are not references", () => {
    for (const t of ["chicken biryani for two", "order a paneer biryani", "I want two dosas"]) expect(isContextlessReference(t, empty)).toBe(false);
  });
  it("a Hinglish quantity word before a named dish is an order (target present), not a reference", () => {
    for (const t of ["ek idli sambar", "ek spicy paneer biryani chahiye 300 ke andar, peanut nahi", "do log ke liye chicken biryani order karo", "teen dosa chahiye", "do paneer tikka"]) expect(isContextlessReference(t, empty)).toBe(false);
  });
  it("a leading 'do' / 'ek' that is part of a sentence is not 'make it two' (\"do not cancel it\", \"ek aur chahiye\" with nothing to refer to is still asked only when it is the whole message)", () => {
    for (const x of ["do not cancel it", "do you have biryani", "ek second", "teen baje order karna", "two minutes please"]) expect(isContextlessReference(x, empty)).toBe(false);
    for (const x of ["do", "do kar do", "ek", "teen karo", "2", "two", "do!"]) expect(isContextlessReference(x, empty)).toBe(true);
  });
  it("with a cart, a bare 'do kar do' / 'make it 2' stays an edit (never asked as contextless)", () => {
    for (const t of ["do kar do", "make it 2"]) expect(isContextlessReference(t, { ...empty, cartItems: 1 })).toBe(false);
  });
});

describe("daypart (IST)", () => {
  it.each([[7, "breakfast"], [12, "lunch"], [17, "snack"], [20, "dinner"], [23, "late_night"], [2, "late_night"], [4, "late_night"], [5, "breakfast"], [10, "breakfast"], [11, "lunch"], [15, "lunch"], [16, "snack"], [19, "dinner"]] as const)(
    "%i:00 IST is %s", (h, dp) => expect(daypart(IST(h))).toBe(dp));
  it("does not depend on the server's timezone", () => expect(daypart(new Date("2031-01-05T14:00:00Z"))).toBe("dinner")); // 19:30 IST
});

describe("options", () => {
  it("every suggestion exists in the dataset and a dish of that name is allowed for the diet", () => {
    for (const [dp, byDiet] of Object.entries(SUGGESTIONS)) {
      for (const [diet, names] of Object.entries(byDiet)) {
        expect(names).toHaveLength(3);
        for (const n of names) {
          const ok = dishes.some((d) => d.name.replace(/ \(.*\)$/, "") === n && isDishAllowedForDiet(diet as Diet, d));
          expect(ok, `${dp}/${diet}: ${n}`).toBe(true);
        }
      }
    }
  });
  it("always returns exactly 3 options", () => {
    for (const diet of ["jain", "veg", "eggetarian", "nonveg"] as const) for (const h of [3, 8, 13, 17, 21]) expect(buildOptions({ diet, now: IST(h) }).options).toHaveLength(3);
  });
  const history: PastOrder[] = [
    { order_id: "o1", restaurant: { id: "R004", name: "Biryani Hub" }, items: [{ dish_id: "D0076", name: "Paneer Biryani", quantity: 1, unit_price: 343 }], total: 343, placed_at: "2031-01-01T10:00:00Z", cancelled: false },
    { order_id: "o2", restaurant: { id: "R004", name: "Biryani Hub" }, items: [{ dish_id: "D0076", name: "Paneer Biryani", quantity: 2, unit_price: 343 }], total: 686, placed_at: "2031-01-02T10:00:00Z", cancelled: false },
    { order_id: "o3", restaurant: { id: "R009", name: "Chaat Hub" }, items: [{ dish_id: "D0200", name: "Pani Puri", quantity: 1, unit_price: 90 }], total: 90, placed_at: "2031-01-03T10:00:00Z", cancelled: true },
  ];
  it("the first option is 'your usual' from past orders (cancelled orders do not count)", () => {
    expect(usualFrom(history)).toMatchObject({ dish_id: "D0076", times: 2 });
    const o = buildOptions({ diet: "veg", now: IST(13), history });
    expect(o.options[0]).toBe("your usual: Paneer Biryani from Biryani Hub");
    expect(o.options).toHaveLength(3);
    expect(o.options.filter((x) => /paneer biryani/i.test(x))).toHaveLength(1);
  });
  it("no usual without history", () => expect(usualFrom([])).toBeNull());
});

describe("the one question", () => {
  const base = { diet: "veg" as const, now: IST(20), lang: "en" as const };
  const all = [
    questionNoTarget(base), questionNoTarget({ ...base, lang: "hinglish" }), questionNoTarget({ ...base, lang: "hi" }),
    questionNoContext(base), questionNoContext({ ...base, lang: "hinglish" }),
    questionCandidates({ typed: "Spice House 7", candidates: [{ name: "Spice Garden 17", city: "Pune" }, { name: "Spice Hub 7" }], lang: "en" }),
    questionCandidates({ typed: "Spice House 7", candidates: [{ name: "Spice Hub 7" }], lang: "hinglish" }),
    questionUnknownAllergen({ word: "sesame", lang: "en" }), questionUnknownAllergen({ word: "sesame", lang: "hinglish" }),
    questionRelaxation({ relaxation: { kind: "budget", from: 300, to: 340 }, limits: { maxTotal: 300, maxEtaMinutes: 30 }, lang: "en" }),
    questionRelaxation({ relaxation: { kind: "eta", from: 30, to: 45 }, limits: { maxEtaMinutes: 30 }, lang: "en" }),
    questionRelaxation({ relaxation: null, limits: {}, lang: "en" }),
    questionSwitchRestaurant({ from: "A", to: "B", items: 2, lang: "en" }),
  ];
  it("every question has exactly one question mark and ends with it", () => {
    for (const q of all) {
      expect(countQuestions(q.text), q.text).toBe(1);
      expect(q.text.endsWith("?"), q.text).toBe(true);
    }
  });
  it("no_target offers 3 concrete options matching diet and time of day, and never asks about things the profile knows", () => {
    const q = questionNoTarget({ diet: "jain", now: IST(13), lang: "en" });
    expect(q.options).toEqual(SUGGESTIONS.lunch.jain);
    for (const o of q.options) expect(q.text).toContain(o);
    expect(q.text).toMatch(/lunch/);
    expect(q.text).not.toMatch(/vegetarian|allerg|address|city|budget|which diet/i);
  });
  it("oneQuestion collapses extra question marks", () => expect(oneQuestion("Really? Sure? Ok")).toBe("Really. Sure. Ok?"));
  it("relaxation names the concrete number", () => {
    expect(all[9]!.text).toContain("Rs 340");
    expect(all[10]!.text).toContain("15 more minutes");
  });
});

describe("isBrowseOnly: a request to look is not a request to order", () => {
  it.each([
    "show me dessert places near me", "dessert places dikhao", "list restaurants", "what options do you have", "show me Chinese restaurants",
    "which restaurants are near me", "restaurants near me", "kya kya hai", "show me healthy options", "list the lunch places", "dessert restaurants dikha do",
  ])("%j is browse-only", (t) => expect(isBrowseOnly(t)).toBe(true));
  it.each([
    "order a rasmalai", "one idli sambar", "show me idli and order it", "get me a dessert", "I want a dessert", "add a biryani", "mujhe dessert chahiye",
    "show me the summary again", "show me my cart", "ok show me the summary", "show me the total", "show me my order status", "show me the paneer biryani", "dosa dikhao", "book a table", "dessert mangao", "order dessert from Chaat Hub 1", "make it two", "yes", "hello",
  ])("%j is NOT browse-only (a dish or an order verb is present)", (t) => expect(isBrowseOnly(t)).toBe(false));
});
