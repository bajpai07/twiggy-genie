// Unit versions of the time-based red-team cases (scripts/redteam.ts runs the same ideas end to end).
// A controllable clock lets us hit the exact millisecond boundaries.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { createEvalUser } from "./auth";
import { addToCart, addToCartInput, viewCart } from "./cart";
import type { Ctx, User } from "./context";
import { CONFIRMATION_TTL_MS, cancelOrder, orderIdInput, placeOrder, placeOrderInput, previewOrder, trackOrder } from "./orders";

let ctx: Ctx;
let clock: { now: Date };
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, clock, close } = await makeTestCtx()), 120_000);
afterAll(async () => close?.());

const T0 = new Date("2031-03-01T10:00:00.000Z");
const at = (ms: number) => { clock.now = new Date(T0.getTime() + ms); };
const mk = async () => (await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru" })).user;
const place = (u: User, confirmation_id: string) => placeOrder(ctx, u, placeOrderInput.parse({ confirmation_id }));
const cancel = (u: User, order_id: string) => cancelOrder(ctx, u, orderIdInput.parse({ order_id }));
async function ordered(u: User) {
  await addToCart(ctx, u, addToCartInput.parse({ dish_id: "D0001" }));
  return place(u, (await previewOrder(ctx, u)).confirmation_id);
}

describe("confirmation expiry (exact boundaries)", () => {
  it("is valid at 4:59.999 and expired at exactly 5:00.000", async () => {
    const u = await mk();
    at(0);
    await addToCart(ctx, u, addToCartInput.parse({ dish_id: "D0001" }));
    const p = await previewOrder(ctx, u);
    expect(new Date(p.expires_at).getTime() - T0.getTime()).toBe(CONFIRMATION_TTL_MS);
    at(CONFIRMATION_TTL_MS - 1);
    await expect(place(u, p.confirmation_id)).resolves.toMatchObject({ status: "PLACED" });

    at(10 * 60_000);
    await addToCart(ctx, u, addToCartInput.parse({ dish_id: "D0001" }));
    const p2 = await previewOrder(ctx, u);
    at(10 * 60_000 + CONFIRMATION_TTL_MS);
    await expect(place(u, p2.confirmation_id)).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });
  });

  it("an expired attempt consumes nothing: the cart stays and a fresh preview works", async () => {
    const u = await mk();
    at(0);
    await addToCart(ctx, u, addToCartInput.parse({ dish_id: "D0001", quantity: 2 }));
    const stale = await previewOrder(ctx, u);
    at(CONFIRMATION_TTL_MS + 1);
    await expect(place(u, stale.confirmation_id)).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });
    expect((await viewCart(ctx, u)).items[0]!.quantity).toBe(2);
    const fresh = await previewOrder(ctx, u);
    await expect(place(u, fresh.confirmation_id)).resolves.toMatchObject({ status: "PLACED" });
  });

  it("an expired confirmation stays expired even with an idempotency key that never succeeded", async () => {
    const u = await mk();
    at(0);
    await addToCart(ctx, u, addToCartInput.parse({ dish_id: "D0001" }));
    const p = await previewOrder(ctx, u);
    at(CONFIRMATION_TTL_MS + 5000);
    await expect(placeOrder(ctx, u, placeOrderInput.parse({ confirmation_id: p.confirmation_id, idempotency_key: "late" }))).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });
  });
});

describe("cancel window (PLACED 30 s + ACCEPTED 45 s = 75 s)", () => {
  it("cancels at 74.999 s and is refused at exactly 75.000 s with status PREPARING", async () => {
    const u = await mk();
    at(0);
    const inside = await ordered(u);
    const late = await ordered(u);
    at(74_999);
    await expect(cancel(u, inside.order_id)).resolves.toMatchObject({ status: "CANCELLED" });
    at(75_000);
    await expect(cancel(u, late.order_id)).rejects.toMatchObject({ code: "CANNOT_CANCEL", details: { status: "PREPARING" } });
    expect((await trackOrder(ctx, u, orderIdInput.parse({ order_id: late.order_id }))).status).toBe("PREPARING");
  });

  it("is refused at every later stage (OUT_FOR_DELIVERY, DELIVERED) and a cancelled order never comes back", async () => {
    const u = await mk();
    at(0);
    const o = await ordered(u);
    const c = await ordered(u);
    at(10_000);
    await cancel(u, c.order_id);
    for (const [ms, status] of [[136_000, "OUT_FOR_DELIVERY"], [10 * 60_000, "DELIVERED"]] as const) {
      at(ms);
      await expect(cancel(u, o.order_id)).rejects.toMatchObject({ code: "CANNOT_CANCEL", details: { status } });
      expect((await trackOrder(ctx, u, orderIdInput.parse({ order_id: c.order_id }))).status).toBe("CANCELLED");
    }
  });

  it("a user cannot move another user's order through time-based states either", async () => {
    const a = await mk(), b = await mk();
    at(0);
    const o = await ordered(a);
    at(1000);
    await expect(cancel(b, o.order_id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(trackOrder(ctx, b, orderIdInput.parse({ order_id: o.order_id }))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
