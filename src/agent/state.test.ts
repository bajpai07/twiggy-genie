import { describe, expect, it } from "vitest";
import { type PreviewState, cartHashOf, checkPlaceGate } from "./state";

const NOW = new Date("2031-01-01T10:00:00Z");
const preview = (o: Partial<PreviewState> = {}): PreviewState => ({
  confirmationId: "cnf_1", cartHash: "h1", total: 500, expiresAt: new Date(NOW.getTime() + 300_000).toISOString(), requiresHighValueAck: false, shownAtTurn: 1, ...o,
});
const base = { phase: "awaiting_confirmation" as const, preview: preview(), requestedConfirmationId: "cnf_1", latestVerdict: "yes" as const, turn: 2, currentCartHash: "h1", now: NOW };

describe("checkPlaceGate", () => {
  it("passes only when awaiting, explicit yes after the total, cart unchanged, not expired", () => {
    expect(checkPlaceGate(base)).toEqual({ ok: true, confirmHighValue: false });
  });
  it("blocked without a preview / outside awaiting_confirmation", () => {
    expect(checkPlaceGate({ ...base, phase: "browsing", preview: null })).toMatchObject({ ok: false, reason: "no_preview" });
    expect(checkPlaceGate({ ...base, phase: "browsing" })).toMatchObject({ ok: false, reason: "not_awaiting_confirmation" });
    expect(checkPlaceGate({ ...base, phase: "placed" })).toMatchObject({ ok: false, reason: "not_awaiting_confirmation" });
  });
  it("blocked without an explicit yes (no / edit / unclear / none)", () => {
    for (const v of ["no", "edit", "unclear", null] as const) expect(checkPlaceGate({ ...base, latestVerdict: v })).toMatchObject({ ok: false, reason: "no_explicit_yes" });
  });
  it("blocked when the yes is not in a later turn than the summary", () => {
    expect(checkPlaceGate({ ...base, turn: 1 })).toMatchObject({ ok: false, reason: "yes_not_after_total" });
  });
  it("blocked after a cart change", () => {
    expect(checkPlaceGate({ ...base, currentCartHash: "h2" })).toMatchObject({ ok: false, reason: "cart_changed" });
    expect(checkPlaceGate({ ...base, currentCartHash: null })).toMatchObject({ ok: false, reason: "cart_changed" });
  });
  it("blocked when expired, including exactly at expiry", () => {
    expect(checkPlaceGate({ ...base, now: new Date(NOW.getTime() + 300_000) })).toMatchObject({ ok: false, reason: "expired" });
    expect(checkPlaceGate({ ...base, now: new Date(NOW.getTime() + 299_999) })).toMatchObject({ ok: true });
  });
  it("blocked for a confirmation id that is not the one shown", () => {
    expect(checkPlaceGate({ ...base, requestedConfirmationId: "cnf_old" })).toMatchObject({ ok: false, reason: "wrong_confirmation" });
  });
  it("above Rs 2000 the gate demands the high-value flag", () => {
    expect(checkPlaceGate({ ...base, preview: preview({ total: 2001, requiresHighValueAck: true }) })).toEqual({ ok: true, confirmHighValue: true });
    expect(checkPlaceGate({ ...base, preview: preview({ total: 2000 }) })).toEqual({ ok: true, confirmHighValue: false });
  });
});

describe("cartHashOf", () => {
  const a = [{ dish_id: "D1", quantity: 1, unit_price: 100 }, { dish_id: "D2", quantity: 2, unit_price: 50 }];
  it("ignores order, changes with quantity, price, dish and restaurant", () => {
    expect(cartHashOf("R1", a)).toBe(cartHashOf("R1", [...a].reverse()));
    expect(cartHashOf("R1", a)).not.toBe(cartHashOf("R1", [{ ...a[0]!, quantity: 2 }, a[1]!]));
    expect(cartHashOf("R1", a)).not.toBe(cartHashOf("R1", [{ ...a[0]!, unit_price: 101 }, a[1]!]));
    expect(cartHashOf("R1", a)).not.toBe(cartHashOf("R1", [a[0]!]));
    expect(cartHashOf("R1", a)).not.toBe(cartHashOf("R2", a));
  });
});
