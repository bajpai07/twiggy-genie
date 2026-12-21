import { describe, expect, it } from "vitest";
import { canTakeOrders } from "./restaurant";

describe("closed restaurant", () => {
  it("blocks orders when is_open is false", () => {
    expect(canTakeOrders({ is_open: false })).toBe(false);
    expect(canTakeOrders({ is_open: true })).toBe(true);
  });
});
