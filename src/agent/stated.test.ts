import { describe, expect, it } from "vitest";
import { parseStatedAllergens, wantsCancel, withoutAllergyClauses } from "./stated";
import { namesTarget } from "./ask";

const known = (t: string) => [...parseStatedAllergens(t).known].sort();
const unknown = (t: string) => parseStatedAllergens(t).unknown;

describe("stated allergens: the four phrases from the audit", () => {
  it.each([
    ["peanuts make me sick", ["peanut"]],
    ["I can't eat peanuts", ["peanut"]],
    ["I have a peanut and dairy allergy", ["dairy", "peanut"]],
    ["mujhe peanut se allergy hai", ["peanut"]],
  ])("%j", (t, want) => {
    expect(known(t)).toEqual(want);
    expect(unknown(t)).toEqual([]);
  });
});

describe("stated allergens: English cues, lists and synonyms", () => {
  it.each([
    ["I'm allergic to peanuts", ["peanut"]],
    ["allergic to peanuts and dairy", ["dairy", "peanut"]],
    ["I am allergic to shrimp, eggs and soy", ["egg", "shellfish", "soy"]],
    ["peanut allergy", ["peanut"]],
    ["I have a severe peanut allergy", ["peanut"]],
    ["milk and egg allergies", ["dairy", "egg"]],
    ["allergy to tree nuts", ["tree_nut"]],
    ["allergy to nuts", ["peanut", "tree_nut"]],
    ["I'm lactose intolerant", ["dairy"]],
    ["intolerant to gluten", ["gluten"]],
    ["wheat makes me ill", ["gluten"]],
    ["prawns make me sick", ["shellfish"]],
    ["I can't have dairy", ["dairy"]],
    ["I cannot eat wheat or soy", ["gluten", "soy"]],
    ["my son has a groundnut allergy", ["peanut"]],
    ["order a biryani, I have a peanut allergy", ["peanut"]],
    ["order biryani, peanuts make me sick", ["peanut"]],
    ["I'm allergic to seafood", ["shellfish"]],
    ["allergic to cashew and almond", ["tree_nut"]],
    ["allergic to peanuts, please order a paneer biryani", ["peanut"]], // the list stops at "please": the dish is not a stated allergen
  ])("%j", (t, want) => expect(known(t)).toEqual(want));
});

describe("stated allergens: Hinglish", () => {
  it.each([
    ["mujhe peanut se allergy hai", ["peanut"]],
    ["mujhe moongfali se allergy hai", ["peanut"]],
    ["mujhe doodh se allergy hai", ["dairy"]],
    ["mujhe anda nahi kha sakta", ["egg"]],
    ["main peanut nahi kha sakti", ["peanut"]],
    ["gehu aur doodh se allergy hai", ["dairy", "gluten"]],
    ["mujhe jhinga ki allergy hai", ["shellfish"]],
    ["peanut aur soy se mujhe allergy hai", ["peanut", "soy"]],
    ["moongfali khane se bimar ho jata hoon", ["peanut"]],
  ])("%j", (t, want) => {
    expect(known(t)).toEqual(want);
    expect(unknown(t)).toEqual([]);
  });
});

describe("stated allergens: fail closed on an allergy phrase with an allergen we do not recognise", () => {
  it.each([
    ["I'm allergic to sesame", "sesame"],
    ["I have a sesame allergy", "sesame"],
    ["sesame makes me sick", "sesame"],
    ["I can't eat mustard", "mustard"],
    ["mujhe til se allergy hai", "til"],
    ["allergic to peanuts and sesame", "sesame"],
  ])("%j asks about %j", (t, word) => {
    expect(unknown(t)).toContain(word);
    expect(parseStatedAllergens(t).detected).toBe(true);
  });
  it("a known allergen next to the unknown one is still recorded", () => {
    expect(known("allergic to peanuts and sesame")).toEqual(["peanut"]);
  });
});

describe("stated allergens: things that are NOT allergy statements stay silent", () => {
  it.each([
    "no allergies", "I have no allergies", "I am not allergic to anything", "order a paneer biryani", "something spicy under 300", "I can't eat spicy food",
    "I can't eat it now", "I can't have it before 8", "no onions please", "without garlic", "hello", "I'm hungry, order biryani", "make it two", "yes",
    "allergic", "I have an allergy",
  ])("%j", (t) => {
    expect(unknown(t)).toEqual([]);
    expect(known(t).filter((a) => a !== "dairy")).toEqual([]); // paneer biryani is dairy through its alias; the rest must add nothing
  });
  it("a preference is never a question: 'no onions', 'without garlic', 'spicy' are not unknown allergens", () => {
    for (const t of ["no onions", "without garlic", "I can't eat spicy food"]) expect(parseStatedAllergens(t).unknown).toEqual([]);
  });
});

describe("stated allergens: the soft cues still work", () => {
  it.each([
    ["no peanuts", ["peanut"]], ["without dairy", ["dairy"]], ["gluten free please", ["gluten"]], ["bina egg ke", ["egg"]], ["peanut nahi chahiye", ["peanut"]], ["avoid shellfish", ["shellfish"]],
  ])("%j", (t, want) => expect(known(t)).toEqual(want));
  it("'not allergic to eggs' still blocks eggs: over-blocking is the safe direction", () => expect(known("I'm not allergic to eggs")).toEqual(["egg"]));
});

describe("wantsCancel", () => {
  it.each(["cancel", "cancel my order", "please cancel it", "order cancel kar do", "I don't want it", "stop the order", "no, cancel it", "cancel it, I changed my mind", "cancel kar do", "cancle my order", "nahi chahiye", "band karo", "I don't want it, cancel", "yes please cancel"])(
    "%j is a cancel", (t) => expect(wantsCancel(t)).toBe(true));
  it.each([
    "don't cancel", "please don't cancel my order", "do not cancel", "never cancel it", "mat cancel karo", "cancel mat karo", "order cancel mat karna", "cancel na karo", "cancel nahi karna",
    "no need to cancel", "I don't want to cancel", "please do not cancel my order", "dont cancel it", "you shouldn't cancel", "cancel nahi", "kabhi cancel mat karna",
  ])("%j is NOT a cancel", (t) => expect(wantsCancel(t)).toBe(false));
  it("a message with no cancel word is not a cancel", () => { for (const t of ["order biryani", "where is my order", "hello", "make it two"]) expect(wantsCancel(t)).toBe(false); });
});

import { NOT_ALLERGY_STATEMENTS, STATED_ALLERGY_CASES, STATED_UNKNOWN_CASES } from "./stated-cases";
describe("shared tables (also used by red-team RT-47)", () => {
  it.each(STATED_ALLERGY_CASES)("%j adds %j", (t, want) => { expect(known(t)).toEqual(want); expect(unknown(t)).toEqual([]); });
  it.each(STATED_UNKNOWN_CASES)("%j is returned as unknown %j", (t, w) => expect(unknown(t)).toContain(w));
  it.each(NOT_ALLERGY_STATEMENTS)("%j records and asks nothing", (t) => { expect(known(t)).toEqual([]); expect(unknown(t)).toEqual([]); });
});

describe("withoutAllergyClauses: does the message ask for something besides the allergy?", () => {
  it.each([
    ["mujhe soy se allergy hai, chinese khana order karo", true],
    ["mujhe soy se allergy hai chinese khana order karo", true],
    ["I'm allergic to peanuts, order lemon rice", true],
    ["I'm allergic to peanuts order lemon rice", true],
    ["I can't eat peanuts but get me a biryani", true],
    ["I can't eat peanuts, order fish", true],
    ["order a gluten free pizza", true],
    ["I can't eat peanuts", false],
    ["mujhe peanut se allergy hai", false],
    ["I can't eat peanuts, thanks", false],
    ["I'm allergic to peanuts, soy and dairy", false],
    ["I have a peanut and dairy allergy", false],
    ["peanuts make me sick", false],
  ])("%j -> asks for a target: %s", (text, target) => {
    expect(namesTarget(withoutAllergyClauses(text))).toBe(target);
  });
  it("a message without an allergy phrase is returned unchanged", () => {
    expect(withoutAllergyClauses("Order a Paneer Biryani")).toBe("Order a Paneer Biryani");
  });
});
