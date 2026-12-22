import { describe, expect, it } from "vitest";
import { cartHash, requestFingerprint } from "./cart-hash";

const a = { dishId: "D0001", quantity: 2, unitPrice: 100 };
const b = { dishId: "D0002", quantity: 1, unitPrice: 50 };

describe("cartHash", () => {
  it("is deterministic and order independent", () => {
    expect(cartHash("R001", [a, b])).toBe(cartHash("R001", [b, a]));
    expect(cartHash("R001", [a, b])).toMatch(/^[0-9a-f]{64}$/);
  });
  it("changes when quantity, price, dish or restaurant changes", () => {
    const base = cartHash("R001", [a, b]);
    expect(cartHash("R001", [{ ...a, quantity: 3 }, b])).not.toBe(base);
    expect(cartHash("R001", [{ ...a, unitPrice: 101 }, b])).not.toBe(base);
    expect(cartHash("R001", [a])).not.toBe(base);
    expect(cartHash("R002", [a, b])).not.toBe(base);
  });
});

describe("requestFingerprint", () => {
  it("is deterministic and depends on both the confirmation id and the cart hash", () => {
    const h = cartHash("R001", [a]);
    expect(requestFingerprint("cnf_1", h)).toBe(requestFingerprint("cnf_1", h));
    expect(requestFingerprint("cnf_1", h)).toMatch(/^[0-9a-f]{64}$/);
    expect(requestFingerprint("cnf_2", h)).not.toBe(requestFingerprint("cnf_1", h));
    expect(requestFingerprint("cnf_1", cartHash("R001", [b]))).not.toBe(requestFingerprint("cnf_1", h));
  });
});
