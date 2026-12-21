import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { matchRestaurantName, similarity } from "./fuzzy";

type R = { id: string; name: string; city: string };
const all: R[] = JSON.parse(readFileSync("data/restaurants.json", "utf8"));

describe("similarity", () => {
  it("is 1 for equal text, case and spacing insensitive, and low for unrelated text", () => {
    expect(similarity("Spice House", "  spice   HOUSE ")).toBe(1);
    expect(similarity("spice house", "spise house")).toBeGreaterThan(0.8);
    expect(similarity("spice house", "dragon hub")).toBeLessThan(0.4);
  });
});

describe("matchRestaurantName (intent 6: 'Spice House 7')", () => {
  it("never guesses from the number alone: R007 is NOT a candidate for 'Spice House 7'", () => {
    const r = matchRestaurantName("Spice House 7", all);
    expect(r.status).toBe("candidates");
    const ids = r.candidates.map((c) => c.id);
    expect(ids).toContain("R064");
    expect(ids).toContain("R094");
    expect(ids).not.toContain("R007");
    for (const c of r.candidates) expect(c.name.toLowerCase()).toContain("spice house");
  });

  it("returns an exact match when text and number both match", () => {
    const r = matchRestaurantName("dosa junction 7", all);
    expect(r.status).toBe("exact");
    expect(r.candidates.map((c) => c.id)).toEqual(["R007"]);
  });

  it("a name without a number is ambiguous when several share the text", () => {
    const r = matchRestaurantName("Spice House", all);
    expect(r.status).toBe("candidates");
    expect(r.candidates.length).toBeGreaterThanOrEqual(2);
  });

  it("tolerates typos but still returns candidates, never an exact guess", () => {
    const r = matchRestaurantName("Spise Hous", all);
    expect(r.status).toBe("candidates");
    expect(r.candidates.map((c) => c.id)).toContain("R064");
  });

  it("a bare number or empty text matches nothing", () => {
    expect(matchRestaurantName("7", all).status).toBe("none");
    expect(matchRestaurantName("", all).status).toBe("none");
    expect(matchRestaurantName("   ", all).status).toBe("none");
  });

  it("unrelated names give none", () => {
    expect(matchRestaurantName("zzzz qqqq", all)).toEqual({ status: "none", candidates: [], total_candidates: 0 });
  });

  it("caps candidates at 5 but reports the real total", () => {
    const r = matchRestaurantName("Chaat", all);
    expect(r.candidates.length).toBeLessThanOrEqual(5);
    expect(r.total_candidates).toBeGreaterThanOrEqual(r.candidates.length);
  });
});
