import { describe, expect, it } from "vitest";
import { ERROR_CODES, ServiceError } from "./errors";

describe("ServiceError", () => {
  it("exposes the structured codes the MCP tools must return", () => {
    for (const c of [
      "ALLERGEN_CONFLICT", "DIET_CONFLICT", "RESTAURANT_CLOSED", "RESTAURANT_NOT_IN_CITY", "EMAIL_TAKEN", "CONFIRMATION_EXPIRED",
      "CONFIRMATION_INVALID", "HIGH_VALUE_ACK_REQUIRED", "CART_RESTAURANT_MISMATCH", "UNAUTHORIZED",
      "NOT_FOUND", "CANNOT_CANCEL", "EMPTY_CART", "INVALID_INPUT", "IDEMPOTENCY_KEY_MISMATCH", "INTERNAL_ERROR",
    ]) expect(ERROR_CODES).toContain(c);
  });
  it("carries code, message and details", () => {
    const e = new ServiceError("ALLERGEN_CONFLICT", "has peanut", { allergens: ["peanut"] });
    expect(e).toBeInstanceOf(Error);
    expect(e.toJSON()).toEqual({ code: "ALLERGEN_CONFLICT", message: "has peanut", details: { allergens: ["peanut"] } });
  });
});
