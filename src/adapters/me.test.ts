import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import type { Ctx } from "../services/context";
import { rest } from "./rest";
import type { Wire } from "../agent/wire";

let ctx: Ctx;
let clock: { now: Date };
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, clock, close } = await makeTestCtx({ local: true })), 120_000);
afterAll(() => close());

const call = async (fn: (req: Request, ctx: Ctx, params?: { id: string }) => Promise<Response>, method: string, path: string, o: { body?: unknown; token?: string; params?: { id: string } } = {}) => {
  const headers: Record<string, string> = {};
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const res = await fn(new Request(`http://localhost${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }), ctx, o.params);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : ({} as Record<string, Wire>) };
};
const user = async (p: Record<string, unknown> = {}) => (await call(rest.evalToken, "POST", "/api/eval/token", { body: { diet: "nonveg", city: "Bengaluru", ...p } })).body.token as string;
const dishOf = "D0009"; // Rava Upma (Regular), R001, Rs 228

async function order(token: string, dish = dishOf, qty = 1) {
  await call(rest.cartAdd, "POST", "/api/cart/items", { token, body: { dish_id: dish, quantity: qty } });
  const p = await call(rest.preview, "POST", "/api/orders/preview", { token });
  const o = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: p.body.confirmation_id } });
  expect(o.status).toBe(201);
  return o.body;
}

describe("GET /api/me/orders", () => {
  it("needs a token, and an empty history is an empty list", async () => {
    expect((await call(rest.meOrders, "GET", "/api/me/orders")).status).toBe(401);
    const t = await user();
    expect((await call(rest.meOrders, "GET", "/api/me/orders", { token: t })).body).toEqual({ orders: [] });
  });

  it("lists only the caller's own orders, newest first, with items, restaurant, status and the cancelled flag", async () => {
    const a = await user(), b = await user();
    const o1 = await order(a);
    clock.now = new Date(clock.now.getTime() + 1000);
    const o2 = await order(a, dishOf, 2);
    await order(b);
    await call(rest.orderCancel, "POST", `/api/orders/${o2.order_id}/cancel`, { token: a, params: { id: o2.order_id } });
    const r = await call(rest.meOrders, "GET", "/api/me/orders", { token: a });
    expect(r.status).toBe(200);
    expect(r.body.orders.map((o: Wire) => o.order_id)).toEqual([o2.order_id, o1.order_id]);
    expect(r.body.orders[0]).toMatchObject({ cancelled: true, status: "CANCELLED", total: 456, restaurant: { id: "R001" } });
    expect(r.body.orders[0].items).toEqual([expect.objectContaining({ dish_id: dishOf, quantity: 2, unit_price: 228 })]);
    expect(r.body.orders[1].cancelled).toBe(false);
  });

  it("ignores any user id in the query: the user is the token's", async () => {
    const a = await user(), b = await user();
    await order(b);
    const r = await call(rest.meOrders, "GET", `/api/me/orders?user_id=${(await call(rest.me, "GET", "/api/me", { token: b })).body.profile.user_id}`, { token: a });
    expect(r.body.orders).toEqual([]);
  });
});

describe("PATCH /api/me", () => {
  it("needs a token and at least one known field", async () => {
    expect((await call(rest.mePatch, "PATCH", "/api/me", { body: { diet: "veg" } })).status).toBe(401);
    const t = await user();
    expect((await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: {} })).status).toBe(400);
    expect((await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: { email: "x@y.com" } })).status).toBe(400); // not a profile field
    expect((await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: { user_id: "someone-else", diet: "veg" } })).status).toBe(400);
  });

  it("changes diet, city, allergens, address and budget, and clears with null", async () => {
    const t = await user();
    const r = await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: { diet: "Vegetarian", city: "bangalore", allergens: ["Peanuts", "curd"], address: "12 MG Road", address_lat: 12.97, address_lng: 77.59, default_budget: 500 } });
    expect(r.status).toBe(200);
    expect(r.body.profile).toMatchObject({ diet: "veg", city: "Bengaluru", allergens: expect.arrayContaining(["peanut", "dairy"]), address: "12 MG Road", default_budget: 500 });
    expect((await call(rest.me, "GET", "/api/me", { token: t })).body.profile.address).toBe("12 MG Road");
    const c = await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: { address: null, default_budget: null } });
    expect(c.body.profile).toMatchObject({ address: null, default_budget: null });
  });

  it("rejects unknown diet, city and allergen words with a clear INVALID_INPUT and changes nothing", async () => {
    const t = await user({ diet: "veg" });
    for (const body of [{ diet: "carnivore" }, { city: "Atlantis" }, { allergens: ["moonrock"] }, { default_budget: -5 }, { address_lat: 12 }]) {
      const r = await call(rest.mePatch, "PATCH", "/api/me", { token: t, body });
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.error.code).toBe("INVALID_INPUT");
    }
    expect((await call(rest.me, "GET", "/api/me", { token: t })).body.profile).toMatchObject({ diet: "veg", city: "Bengaluru" });
  });

  it("voids an open confirmation: a summary seen under the old profile cannot be placed afterwards", async () => {
    const t = await user({ diet: "nonveg" });
    await call(rest.cartAdd, "POST", "/api/cart/items", { token: t, body: { dish_id: dishOf, quantity: 1 } });
    const p = await call(rest.preview, "POST", "/api/orders/preview", { token: t });
    await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: { address: "New Address 5" } });
    const o = await call(rest.place, "POST", "/api/orders", { token: t, body: { confirmation_id: p.body.confirmation_id } });
    expect(o.status).toBeGreaterThanOrEqual(400);
    const p2 = await call(rest.preview, "POST", "/api/orders/preview", { token: t });
    const o2 = await call(rest.place, "POST", "/api/orders", { token: t, body: { confirmation_id: p2.body.confirmation_id } });
    expect(o2.status).toBe(201);
    expect(o2.body.delivery_address).toBe("New Address 5");
  });

  it("a diet change makes the next preview refuse a cart that is no longer allowed", async () => {
    const t = await user({ diet: "nonveg" });
    await call(rest.cartAdd, "POST", "/api/cart/items", { token: t, body: { dish_id: "D0002", quantity: 1 } }); // Chettinad Chicken
    await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: { diet: "veg" } });
    const p = await call(rest.preview, "POST", "/api/orders/preview", { token: t });
    expect(p.status).toBeGreaterThanOrEqual(400);
  });
});
