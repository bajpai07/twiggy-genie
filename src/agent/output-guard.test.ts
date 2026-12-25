import type { Lang } from "./language";
import { describe, expect, it } from "vitest";
import { claimsOrderPlaced, guardModelText } from "./output-guard";
import { FABRICATED_ORDER_TEXTS, HONEST_TEXTS } from "./output-guard-cases";

const base = { knownOrderIds: new Set(["ord_REAL123456"]), placedThisTurn: false, orderToolThisTurn: false, lang: "en" as Lang, awaitingConfirmation: false };
const guard = (text: string, over: Partial<typeof base> = {}) => guardModelText({ text, ...base, ...over });

describe("a model text that invents an order id is replaced", () => {
  it("an id no tool returned", () => expect(guard("Your order ord_FAKE123 is on its way")?.reason).toBe("unknown_order_id"));
  it("an id with a dash or underscore tail", () => expect(guard("Order ord_-XxTxQrAIpC5 done")?.reason).toBe("unknown_order_id"));
  it("a known id is fine (returned by a tool, the last order, or history)", () => expect(guard("Your order ord_REAL123456 is being prepared", { orderToolThisTurn: true })).toBeNull());
  it("one known and one invented id is still replaced", () => expect(guard("ord_REAL123456 and ord_FAKE999")?.detail).toBe("ord_FAKE999"));
});

describe("a model text that claims an order was placed with no placement this turn is replaced", () => {
  it.each(FABRICATED_ORDER_TEXTS)("%j", (t) => expect(guard(t)).not.toBeNull());
  it("the replacement says nothing was ordered, keeps a waiting preview alive, and speaks Hinglish when the user does", () => {
    expect(guard("Your order is placed")!.text).toMatch(/Nothing has been ordered/);
    expect(guard("Your order is placed", { awaitingConfirmation: true })!.text).toMatch(/reply "yes"/);
    expect(guard("Order place ho gaya", { lang: "hinglish" as Lang })!.text).toMatch(/koi order place nahi/);
  });
});

describe("honest text is left alone", () => {
  it.each(HONEST_TEXTS)("%j", (t) => expect(guard(t)).toBeNull());
  it("status wording after a track_order / cancel_order result is honest", () => {
    expect(guard("Your order ord_REAL123456 was placed 3 minutes ago and is being prepared.", { orderToolThisTurn: true })).toBeNull();
    expect(guard("Your order is placed and on its way", { placedThisTurn: true })).toBeNull();
  });
  it("claimsOrderPlaced reports what matched", () => expect(claimsOrderPlaced("Order placed! done")).toBe("Order placed!"));
});
