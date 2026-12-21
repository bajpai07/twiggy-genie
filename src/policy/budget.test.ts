import { describe, expect, it } from "vitest";
import { MAX_ORDER_TOTAL_INR, checkBudget } from "./budget";

describe("budget", () => {
  it("hard limit is 2000 rupees", () => {
    expect(MAX_ORDER_TOTAL_INR).toBe(2000);
  });

  it("accepts totals up to and including 2000", () => {
    expect(checkBudget(1999)).toEqual({ ok: true });
    expect(checkBudget(2000)).toEqual({ ok: true });
  });

  it("rejects totals over 2000", () => {
    expect(checkBudget(2001)).toEqual({ ok: false, reason: "over_order_limit", limit: 2000 });
  });

  it("applies a tighter user budget when given", () => {
    expect(checkBudget(300, 300)).toEqual({ ok: true });
    expect(checkBudget(301, 300)).toEqual({ ok: false, reason: "over_user_budget", limit: 300 });
  });

  it("the 2000 hard limit wins over a looser user budget", () => {
    expect(checkBudget(2500, 5000)).toEqual({ ok: false, reason: "over_order_limit", limit: 2000 });
  });

  it("rejects invalid totals", () => {
    expect(checkBudget(-1)).toEqual({ ok: false, reason: "invalid_amount" });
    expect(checkBudget(Number.NaN)).toEqual({ ok: false, reason: "invalid_amount" });
  });
});
