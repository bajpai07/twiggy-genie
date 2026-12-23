import { describe, expect, it } from "vitest";
import { resolveVerbatimCandidate, sanitizeSearchArgs } from "./search-guard";

describe("sanitizeSearchArgs: hard filters only come from what the user said", () => {
  it("drops a price derived from the default budget", () => {
    const g = sanitizeSearchArgs({ query: "paneer biryani", max_price: 40, min_rating: 3 }, {}, "order 10 paneer biryanis");
    expect(g.args).toEqual({ query: "paneer biryani" });
    expect(g.removed).toEqual(["max_price", "min_rating"]);
  });
  it("resets a wrong number to the stated limit and keeps a right one", () => {
    expect(sanitizeSearchArgs({ max_price: 200 }, { maxTotal: 350 }, "dinner under 350").args.max_price).toBe(350);
    expect(sanitizeSearchArgs({ max_price: 350, max_eta_minutes: 30 }, { maxTotal: 350, maxEtaMinutes: 30 }, "x").removed).toEqual([]);
    expect(sanitizeSearchArgs({ max_eta_minutes: 45 }, {}, "dinner").args).toEqual({});
  });
  it("keeps min_rating only when the user talked about ratings", () => {
    expect(sanitizeSearchArgs({ min_rating: 4.5 }, {}, "top rated biryani").args.min_rating).toBe(4.5);
    expect(sanitizeSearchArgs({ min_rating: 4.5 }, {}, "a biryani").args.min_rating).toBeUndefined();
  });
  it("drops filler queries and cuisines that do not exist, keeps real ones", () => {
    expect(sanitizeSearchArgs({ query: "Jain", cuisine: "Jain", veg: true }, {}, "jain food").args).toEqual({ veg: true });
    expect(sanitizeSearchArgs({ query: "jain gluten free dinner" }, {}, "x").args).toEqual({});
    expect(sanitizeSearchArgs({ query: "paneer", cuisine: "North Indian" }, {}, "x").args).toEqual({ query: "paneer", cuisine: "North Indian" });
    expect(sanitizeSearchArgs({ cuisine: "dessert" }, {}, "x").args).toEqual({ cuisine: "dessert" }); // the server matches by substring: "desserts"
    expect(sanitizeSearchArgs({ cuisine: "south" }, {}, "x").args).toEqual({ cuisine: "south" });
  });
  it("never touches other arguments", () => {
    const a = { city: "Pune", veg: true, cuisine: "Indian", limit: 5, open_only: true, query: "x" };
    expect(sanitizeSearchArgs(a, {}, "x").args).toEqual(a);
  });
});

describe("resolveVerbatimCandidate", () => {
  const c = [{ id: "R013", name: "Spice Junction 13", city: "Mumbai" }, { id: "R105", name: "Spice Junction 105", city: "Delhi" }];
  it("resolves when exactly one candidate's full name is in the user's words", () => {
    expect(resolveVerbatimCandidate({ status: "candidates", candidates: c }, "order Dabeli from Spice Junction 13")?.id).toBe("R013");
    expect(resolveVerbatimCandidate({ status: "candidates", candidates: c }, "order Dabeli from Spice Junction 130")).toBeNull(); // a longer number is not the same name
  });
  it("does not resolve typos, partial names or other statuses", () => {
    expect(resolveVerbatimCandidate({ status: "candidates", candidates: c }, "from Spice House 7")).toBeNull();
    expect(resolveVerbatimCandidate({ status: "exact", candidates: c }, "Spice Junction 13")).toBeNull();
    expect(resolveVerbatimCandidate(undefined, "x")).toBeNull();
  });
});
