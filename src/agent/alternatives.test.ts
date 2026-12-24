import { describe, expect, it } from "vitest";
import { type AltCandidate, isVague, queryDishWords, rankAlternatives } from "./alternatives";

const c = (dishId: string, dish: string, restaurant: string, cuisine: string, rating: number, price = 200): AltCandidate => ({ dishId, dish, restaurant, cuisine, rating, price });
const POOL = [
  c("1", "Gulab Jamun (Large)", "Sweet Corner 1", "Desserts", 4.9),
  c("2", "Butter Chicken (Special)", "Masala Kitchen 17", "North Indian", 4.7),
  c("3", "Veg Pulao", "Rice House 2", "North Indian", 4.1),
  c("4", "Jeera Rice", "Dosa House 41", "South Indian", 4.3),
  c("5", "Raita", "Masala Kitchen 17", "North Indian", 4.8),
  c("6", "Chicken Biryani Special", "Biryani Co 9", "Biryani", 3.9),
  c("7", "Mysore Masala Dosa", "Dosa House 41", "South Indian", 4.6),
];

describe("rankAlternatives (not-found and vague requests)", () => {
  it("a missing 'chicken biryani' is answered with the same kind of dish (rice) and shared words before rating", () => {
    const top = rankAlternatives("chicken biryani for two", POOL.filter((x) => x.dishId !== "6"), 3).map((x) => x.dishId);
    expect(top.slice(0, 2).sort()).toEqual(["3", "4"]); // pulao and jeera rice are the rice dishes
    expect(top).not.toContain("1"); // never the dessert for a dinner request
  });
  it("shared words with the query beat a higher rating", () => {
    expect(rankAlternatives("chicken biryani", POOL, 1)[0]!.dishId).toBe("6");
  });
  it("a vague request ('dinner') prefers main dishes: desserts and sides come last, whatever their rating", () => {
    const ids = rankAlternatives("dinner", POOL, 7).map((x) => x.dishId);
    expect(ids.slice(0, 4)).toEqual(expect.arrayContaining(["2", "7"]));
    expect(ids.indexOf("1")).toBeGreaterThan(ids.indexOf("3"));
    expect(ids.indexOf("5")).toBeGreaterThan(ids.indexOf("3"));
    expect(rankAlternatives("jain food, gluten free", POOL, 1)[0]!.dishId).toBe("2"); // diet words do not name a dish
  });
  it("an explicit dessert request is not penalised", () => {
    expect(rankAlternatives("a dessert", POOL, 1)[0]!.dishId).toBe("1");
  });
  it("is deterministic: ties break on rating, then price, then id; one dish per restaurant first", () => {
    const tie = [c("b", "Plain Rice", "R1", "X", 4, 100), c("a", "Plain Rice", "R2", "X", 4, 100), c("c", "Plain Rice 2", "R1", "X", 4, 50)];
    expect(rankAlternatives("rice", tie, 3).map((x) => x.dishId)).toEqual(["c", "a", "b"]);
    expect(rankAlternatives("rice", [...tie].reverse(), 3).map((x) => x.dishId)).toEqual(["c", "a", "b"]);
  });
  it("vagueness is about dish words, not diet or meal words", () => {
    expect(isVague("jain food, gluten free")).toBe(true);
    expect(isVague("something spicy under 300 for dinner")).toBe(true);
    expect(isVague("chicken biryani for two")).toBe(false);
    expect(queryDishWords("two masala dosas")).toEqual(["masala", "dosa"]);
  });
});
