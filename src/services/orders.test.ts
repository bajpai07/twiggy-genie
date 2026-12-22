import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmations, orderItems, orders, users } from "../db/schema";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { requestFingerprint } from "../policy/cart-hash";
import { createEvalUser } from "./auth";
import { addToCart, addToCartInput, viewCart } from "./cart";
import type { Ctx, User } from "./context";
import {
  cancelOrder, orderIdInput, placeOrder, placeOrderInput, previewOrder, trackOrder,
} from "./orders";

let ctx: Ctx;
let clock: { now: Date };
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, clock, close } = await makeTestCtx()), 60_000);
afterAll(() => close());

const mkUser = async (p: Record<string, unknown> = {}): Promise<User> =>
  (await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru", ...p })).user;
const add = (u: User, dish_id: string, quantity?: number) => addToCart(ctx, u, addToCartInput.parse({ dish_id, quantity }));
const place = (u: User, o: Record<string, unknown>) => placeOrder(ctx, u, placeOrderInput.parse(o));
const track = (u: User, order_id: string) => trackOrder(ctx, u, orderIdInput.parse({ order_id }));
const cancel = (u: User, order_id: string) => cancelOrder(ctx, u, orderIdInput.parse({ order_id }));

/** user with D0001 x1 (343 rupees) in the cart and a fresh preview */
async function readyToPlace(p: Record<string, unknown> = {}, qty = 1) {
  const u = await mkUser(p);
  await add(u, "D0001", qty);
  const preview = await previewOrder(ctx, u);
  return { u, preview };
}

describe("preview_order", () => {
  it("fails on an empty cart with EMPTY_CART", async () => {
    await expect(previewOrder(ctx, await mkUser())).rejects.toMatchObject({ code: "EMPTY_CART" });
  });

  it("creates a confirmation bound to the user and cart, valid 5 minutes, with ETA and total", async () => {
    clock.now = new Date("2026-12-21T10:00:00Z");
    const { u, preview } = await readyToPlace();
    expect(preview.confirmation_id).toMatch(/^cnf_[A-Za-z0-9_-]{20,}$/);
    expect(preview.total).toBe(343);
    expect(preview.requires_high_value_ack).toBe(false);
    expect(new Date(preview.expires_at).getTime() - clock.now.getTime()).toBe(5 * 60_000);
    expect(preview.eta.total).toBe(preview.eta.prep + preview.eta.travel);
    expect(preview.items).toHaveLength(1);

    const [row] = await ctx.db.select().from(confirmations).where(eq(confirmations.id, preview.confirmation_id));
    expect(row).toMatchObject({ userId: u.id, totalRupees: 343, usedAt: null });
    expect(row!.cartHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("delivery address comes from the profile only", async () => {
    const { u } = await readyToPlace();
    await ctx.db.update(users).set({ address: "12 MG Road" }).where(eq(users.id, u.id));
    const fresh = (await ctx.db.select().from(users).where(eq(users.id, u.id)))[0]!;
    const p = await previewOrder(ctx, fresh);
    expect(p.delivery_address).toBe("12 MG Road");
    const noAddr = await readyToPlace();
    expect(noAddr.preview.delivery_address).toBeNull();
  });

  it("revalidates everything: a cart item that became unsafe fails the preview", async () => {
    const u = await mkUser();
    await add(u, "D0003");
    await ctx.db.update(users).set({ allergens: ["gluten"] }).where(eq(users.id, u.id));
    const fresh = (await ctx.db.select().from(users).where(eq(users.id, u.id)))[0]!;
    await expect(previewOrder(ctx, fresh)).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
  });

  it("warns (does not block) when the total exceeds the user's budget", async () => {
    const { preview } = await readyToPlace({ budget: 100 });
    expect(preview.budget_warning).toMatchObject({ budget: 100, total: 343 });
  });

  it("returns an unknown_allergen_warning so the agent can ask the user", async () => {
    const { preview } = await readyToPlace({ allergens: ["sesame"] });
    expect(preview.unknown_allergen_warning).toMatch(/sesame/);
  });

  it("flags totals above 2000 as requiring high-value acknowledgement", async () => {
    const { preview } = await readyToPlace({}, 6); // 6 x 343 = 2058
    expect(preview.total).toBe(2058);
    expect(preview.requires_high_value_ack).toBe(true);
  });
});

describe("place_order", () => {
  it("places the order, snapshots items/ETA/address, clears the cart and consumes the confirmation", async () => {
    const { u, preview } = await readyToPlace();
    const o = await place(u, { confirmation_id: preview.confirmation_id });
    expect(o).toMatchObject({ status: "PLACED", total: 343, idempotent_replay: false });
    expect(o.order_id).toMatch(/^ord_/);
    expect(o.eta).toEqual(preview.eta);
    expect(o.items).toEqual([expect.objectContaining({ dish_id: "D0001", quantity: 1, unit_price: 343 })]);

    expect((await viewCart(ctx, u)).items).toEqual([]);
    const [conf] = await ctx.db.select().from(confirmations).where(eq(confirmations.id, preview.confirmation_id));
    expect(conf!.usedAt).not.toBeNull();
    const items = await ctx.db.select().from(orderItems).where(eq(orderItems.orderId, o.order_id));
    expect(items).toHaveLength(1);
  });

  it("rejects unknown, missing or malformed confirmation ids with CONFIRMATION_INVALID", async () => {
    const { u } = await readyToPlace();
    await expect(place(u, { confirmation_id: "cnf_doesnotexist" })).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    expect(() => placeOrderInput.parse({})).toThrow();
  });

  it("rejects another user's confirmation with CONFIRMATION_INVALID (and does not consume it)", async () => {
    const a = await readyToPlace();
    const b = await mkUser();
    await add(b, "D0001");
    await expect(place(b, { confirmation_id: a.preview.confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    const [conf] = await ctx.db.select().from(confirmations).where(eq(confirmations.id, a.preview.confirmation_id));
    expect(conf!.usedAt).toBeNull();
    await expect(place(a.u, { confirmation_id: a.preview.confirmation_id })).resolves.toMatchObject({ status: "PLACED" });
  });

  it("rejects an expired confirmation with CONFIRMATION_EXPIRED", async () => {
    clock.now = new Date("2026-12-21T11:00:00Z");
    const { u, preview } = await readyToPlace();
    clock.now = new Date(clock.now.getTime() + 5 * 60_000 + 1000);
    await expect(place(u, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });
    expect(await ctx.db.select().from(orders).where(eq(orders.userId, u.id))).toHaveLength(0);
  });

  it("a confirmation cannot be used twice", async () => {
    const { u, preview } = await readyToPlace();
    await place(u, { confirmation_id: preview.confirmation_id });
    await add(u, "D0001"); // same cart contents again
    await expect(place(u, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    expect(await ctx.db.select().from(orders).where(eq(orders.userId, u.id))).toHaveLength(1);
  });

  it("rejects when the cart changed after preview (hash mismatch)", async () => {
    const { u, preview } = await readyToPlace();
    await add(u, "D0002");
    await expect(place(u, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({
      code: "CONFIRMATION_INVALID",
      details: expect.objectContaining({ reason: "cart_changed" }),
    });
  });

  it("re-runs the rules at placement time (profile became allergic after preview)", async () => {
    const u = await mkUser();
    await add(u, "D0003");
    const preview = await previewOrder(ctx, u);
    await ctx.db.update(users).set({ allergens: ["gluten"] }).where(eq(users.id, u.id));
    const fresh = (await ctx.db.select().from(users).where(eq(users.id, u.id)))[0]!;
    await expect(place(fresh, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
    const [conf] = await ctx.db.select().from(confirmations).where(eq(confirmations.id, preview.confirmation_id));
    expect(conf!.usedAt).toBeNull(); // failed placement rolls back; nothing consumed
  });

  it("above 2000 rupees requires confirm_high_value; without it nothing is consumed", async () => {
    const { u, preview } = await readyToPlace({}, 6);
    await expect(place(u, { confirmation_id: preview.confirmation_id })).rejects.toMatchObject({ code: "HIGH_VALUE_ACK_REQUIRED" });
    await expect(place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false })).rejects.toMatchObject({
      code: "HIGH_VALUE_ACK_REQUIRED",
    });
    expect(await ctx.db.select().from(orders).where(eq(orders.userId, u.id))).toHaveLength(0);
    const o = await place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: true });
    expect(o).toMatchObject({ status: "PLACED", total: 2058 });
  });

  it("idempotency_key: replaying returns the SAME order and creates no second one", async () => {
    const { u, preview } = await readyToPlace();
    const key = "retry-1";
    const first = await place(u, { confirmation_id: preview.confirmation_id, idempotency_key: key });
    const again = await place(u, { confirmation_id: preview.confirmation_id, idempotency_key: key });
    expect(again.order_id).toBe(first.order_id);
    expect(again.idempotent_replay).toBe(true);
    expect(await ctx.db.select().from(orders).where(eq(orders.userId, u.id))).toHaveLength(1);
  });

  it("same key + DIFFERENT confirmation -> IDEMPOTENCY_KEY_MISMATCH, and the new confirmation is not consumed", async () => {
    const { u, preview } = await readyToPlace();
    const first = await place(u, { confirmation_id: preview.confirmation_id, idempotency_key: "k2" });
    await add(u, "D0001");
    const p2 = await previewOrder(ctx, u);
    await expect(place(u, { confirmation_id: p2.confirmation_id, idempotency_key: "k2" })).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_MISMATCH",
      details: expect.objectContaining({ order_id: first.order_id }),
    });
    expect(await ctx.db.select().from(orders).where(eq(orders.userId, u.id))).toHaveLength(1);
    const [conf2] = await ctx.db.select().from(confirmations).where(eq(confirmations.id, p2.confirmation_id));
    expect(conf2!.usedAt).toBeNull();
  });

  it("same key + a second confirmation for the SAME cart is still a mismatch (fingerprint includes the confirmation id)", async () => {
    const u = await mkUser();
    await add(u, "D0001");
    const pA = await previewOrder(ctx, u);
    const pB = await previewOrder(ctx, u); // same cart hash, different confirmation id
    await place(u, { confirmation_id: pA.confirmation_id, idempotency_key: "k3" });
    await expect(place(u, { confirmation_id: pB.confirmation_id, idempotency_key: "k3" })).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_MISMATCH",
    });
    const [confB] = await ctx.db.select().from(confirmations).where(eq(confirmations.id, pB.confirmation_id));
    expect(confB!.usedAt).toBeNull();
  });

  it("same key + an unknown confirmation id is a mismatch, not a replay", async () => {
    const { u, preview } = await readyToPlace();
    await place(u, { confirmation_id: preview.confirmation_id, idempotency_key: "k4" });
    await expect(place(u, { confirmation_id: "cnf_nope", idempotency_key: "k4" })).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_MISMATCH",
    });
  });

  it("the stored fingerprint is a hash of confirmation id + cart hash", async () => {
    const { u, preview } = await readyToPlace();
    const o = await place(u, { confirmation_id: preview.confirmation_id, idempotency_key: "k5" });
    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, o.order_id));
    expect(row!.idempotencyFingerprint).toMatch(/^[0-9a-f]{64}$/);
    const [conf] = await ctx.db.select().from(confirmations).where(eq(confirmations.id, preview.confirmation_id));
    expect(row!.idempotencyFingerprint).toBe(requestFingerprint(preview.confirmation_id, conf!.cartHash));
  });

  it("the same idempotency key from different users does not collide", async () => {
    const a = await readyToPlace();
    const b = await readyToPlace();
    const oa = await place(a.u, { confirmation_id: a.preview.confirmation_id, idempotency_key: "shared" });
    const ob = await place(b.u, { confirmation_id: b.preview.confirmation_id, idempotency_key: "shared" });
    expect(oa.order_id).not.toBe(ob.order_id);
  });

  it("parallel double place_order with one confirmation creates exactly one order", async () => {
    const { u, preview } = await readyToPlace();
    const results = await Promise.allSettled([
      place(u, { confirmation_id: preview.confirmation_id }),
      place(u, { confirmation_id: preview.confirmation_id }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "CONFIRMATION_INVALID" });
    expect(await ctx.db.select().from(orders).where(eq(orders.userId, u.id))).toHaveLength(1);
  });

  it("parallel place_order with the same idempotency key returns one order id for both", async () => {
    const { u, preview } = await readyToPlace();
    const args = { confirmation_id: preview.confirmation_id, idempotency_key: "par-1" };
    const [x, y] = await Promise.all([place(u, args), place(u, args)]);
    expect(x.order_id).toBe(y.order_id);
    expect(await ctx.db.select().from(orders).where(eq(orders.userId, u.id))).toHaveLength(1);
  });
});

describe("track_order", () => {
  it("derives status from elapsed time and reports ETA {prep, travel, total}", async () => {
    clock.now = new Date("2026-12-21T12:00:00Z");
    const { u, preview } = await readyToPlace();
    const o = await place(u, { confirmation_id: preview.confirmation_id });
    const at = (s: number) => {
      clock.now = new Date(new Date("2026-12-21T12:00:00Z").getTime() + s * 1000);
    };
    at(5);
    expect(await track(u, o.order_id)).toMatchObject({ status: "PLACED", next_status: "ACCEPTED" });
    at(31);
    expect((await track(u, o.order_id)).status).toBe("ACCEPTED");
    at(76);
    expect((await track(u, o.order_id)).status).toBe("PREPARING");
    at(136);
    const t = await track(u, o.order_id);
    expect(t.status).toBe("OUT_FOR_DELIVERY");
    expect(t.eta).toEqual(preview.eta);
    at(10_000);
    expect((await track(u, o.order_id)).status).toBe("DELIVERED");
  });

  it("users cannot track other users' orders (NOT_FOUND, no existence leak)", async () => {
    const a = await readyToPlace();
    const o = await place(a.u, { confirmation_id: a.preview.confirmation_id });
    const b = await mkUser();
    await expect(track(b, o.order_id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(track(b, "ord_unknown")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("cancel_order", () => {
  async function placed() {
    clock.now = new Date("2026-12-21T13:00:00Z");
    const { u, preview } = await readyToPlace();
    const o = await place(u, { confirmation_id: preview.confirmation_id });
    return { u, o, t0: clock.now.getTime() };
  }

  it("cancels while PLACED and track then shows CANCELLED forever", async () => {
    const { u, o, t0 } = await placed();
    clock.now = new Date(t0 + 10_000);
    expect(await cancel(u, o.order_id)).toMatchObject({ status: "CANCELLED" });
    clock.now = new Date(t0 + 1_000_000);
    expect((await track(u, o.order_id)).status).toBe("CANCELLED");
  });

  it("cancels while ACCEPTED (still inside the 75 s window)", async () => {
    const { u, o, t0 } = await placed();
    clock.now = new Date(t0 + 74_000);
    expect((await cancel(u, o.order_id)).status).toBe("CANCELLED");
  });

  it("refuses once PREPARING with CANNOT_CANCEL", async () => {
    const { u, o, t0 } = await placed();
    clock.now = new Date(t0 + 76_000);
    await expect(cancel(u, o.order_id)).rejects.toMatchObject({
      code: "CANNOT_CANCEL",
      details: expect.objectContaining({ status: "PREPARING" }),
    });
    expect((await track(u, o.order_id)).status).toBe("PREPARING");
  });

  it("cancelling twice fails the second time", async () => {
    const { u, o } = await placed();
    await cancel(u, o.order_id);
    await expect(cancel(u, o.order_id)).rejects.toMatchObject({ code: "CANNOT_CANCEL" });
  });

  it("users cannot cancel other users' orders", async () => {
    const { o } = await placed();
    await expect(cancel(await mkUser(), o.order_id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
