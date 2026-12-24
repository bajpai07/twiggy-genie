import { describe, expect, it } from "vitest";
import { mergeLimits, parseLimits } from "./limits";
import { detectLanguage, nextLanguage } from "./language";

describe("parseLimits", () => {
  it("parses the flagship intent", () => {
    expect(parseLimits("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian")).toEqual({ maxTotal: 300, maxEtaMinutes: 30, spicy: true });
  });
  it.each([
    ["a dessert under 150", { maxTotal: 150 }],
    ["dinner below Rs 350", { maxTotal: 350 }],
    ["something within ₹ 250", { maxTotal: 250 }],
    ["max 500 rupees", { maxTotal: 500 }],
    ["300 rupees ke andar kuch", { maxTotal: 300 }],
    ["biryani 400 tak", { maxTotal: 400 }],
    ["under Rs. 1,200", { maxTotal: 1200 }],
    ["deliver in 20 mins", { maxEtaMinutes: 20 }],
    ["within 45 minutes please", { maxEtaMinutes: 45 }],
    ["30 minute mein chahiye", { maxEtaMinutes: 30 }],
    ["under 30 minutes", { maxEtaMinutes: 30 }],
    ["paneer wala kuch kam spicy", { mild: true }],
    ["not too spicy", { mild: true }],
    ["mild please", { mild: true }],
    ["something teekha", { spicy: true }],
    ["extra spicy wings", { spicy: true }],
    ["two paneer biryanis", {}],
    ["order 10 paneer biryanis for the office", {}],
  ])("%j", (text, want) => expect(parseLimits(text)).toEqual(want));

  it("a bare time is never read as a price, and a price never as a time", () => {
    expect(parseLimits("under 30 minutes").maxTotal).toBeUndefined();
    expect(parseLimits("under 300").maxEtaMinutes).toBeUndefined();
  });

  it("merge: later numbers win, spicy and mild cancel each other, unrelated limits stay", () => {
    expect(mergeLimits({ maxTotal: 300, spicy: true }, { maxTotal: 200 })).toEqual({ maxTotal: 200, spicy: true });
    expect(mergeLimits({ spicy: true, maxEtaMinutes: 30 }, { mild: true })).toEqual({ mild: true, maxEtaMinutes: 30 });
    expect(mergeLimits({ mild: true }, { spicy: true })).toEqual({ spicy: true });
  });
});

describe("language", () => {
  it.each([
    ["paneer wala kuch kam spicy", "hinglish"], ["haan kar do", "hinglish"], ["mujhe kuch teekha chahiye", "hinglish"], ["ek biryani bhejo", "hinglish"],
    ["order something spicy under 300", "en"], ["make it two", "en"], ["yes", "en"], ["a vegetarian dinner without dairy", "en"], ["मुझे बिरयानी चाहिए", "hi"],
  ])("%j -> %s", (t, l) => expect(detectLanguage(t)).toBe(l));
  it("is sticky for very short replies and switches back after a clear English sentence", () => {
    expect(nextLanguage("hinglish", "ok")).toBe("hinglish");
    expect(nextLanguage("hinglish", "please add a raita to the order")).toBe("en");
    expect(nextLanguage("en", "haan kar do")).toBe("hinglish");
  });
});

describe("Hinglish detection on longer orders", () => {
  it("a long Hinglish order (a verb plus postpositions around English dish and restaurant names) is Hinglish; plain English stays English", () => {
    expect(detectLanguage("Chaat Hub 1 se ek Lemon Rice (Regular) order karo")).toBe("hinglish");
    expect(detectLanguage("Spice Junction 13 se do Masala Dosa (Special) order karo")).toBe("hinglish");
    expect(detectLanguage("please order one lemon rice from Chaat Hub 1 for me")).toBe("en");
    expect(detectLanguage("can you do one thing for me and show the menu of Chaat Hub 1")).toBe("en");
  });
});
