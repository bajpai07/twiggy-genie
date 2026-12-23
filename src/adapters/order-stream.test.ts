import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { createEvalUser } from "../services/auth";
import { addToCart, addToCartInput } from "../services/cart";
import type { Ctx, User } from "../services/context";
import { cancelOrder, placeOrder, placeOrderInput, previewOrder } from "../services/orders";
import { orderStream } from "./order-stream";

let ctx: Ctx;
let clock: { now: Date };
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, clock, close } = await makeTestCtx({ local: true })), 120_000);
afterAll(() => close());

const buy = async (u: User) => {
  await addToCart(ctx, u, addToCartInput.parse({ dish_id: "D0009" }));
  const p = await previewOrder(ctx, u);
  return placeOrder(ctx, u, placeOrderInput.parse({ confirmation_id: p.confirmation_id }));
};
const get = (token: string | null, id: string, o: Parameters<typeof orderStream>[3] = {}) =>
  orderStream(new Request(`http://x/api/orders/${id}/stream`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), ctx, { id }, o);
/** parses the SSE text into [{event, data}] */
const parse = (text: string) => text.split("\n\n").filter((b) => b.includes("event:")).map((b) => ({ event: /event: (.*)/.exec(b)![1]!, data: JSON.parse(/data: (.*)/.exec(b)![1]!) }));
/** a sleep that moves the server clock, so minutes pass in milliseconds */
const fastSleep = (hook?: (ms: number) => Promise<void> | void) => async (ms: number) => { clock.now = new Date(clock.now.getTime() + ms); await hook?.(ms); };

describe("GET /api/orders/:id/stream (SSE)", () => {
  it("needs a token; another user's order is NOT_FOUND, and neither opens a stream", async () => {
    const a = await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru" });
    const b = await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru" });
    const order = await buy(a.user);
    expect((await get(null, order.order_id)).status).toBe(401);
    const other = await get(b.token, order.order_id);
    expect(other.status).toBe(404);
    expect(other.headers.get("content-type")).toContain("json");
    expect((await get(a.token, "ord_does_not_exist")).status).toBe(404);
  });

  it("streams every status in order and ends with done at DELIVERED", async () => {
    const a = await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru" });
    const order = await buy(a.user);
    const res = await get(a.token, order.order_id, { sleep: fastSleep(), maxMs: 10 * 60_000 });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const ev = parse(await res.text());
    expect(ev.filter((e) => e.event === "status").map((e) => e.data.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect(ev.at(-1)).toEqual({ event: "done", data: { status: "DELIVERED" } });
    const first = ev[0]!.data;
    expect(first).toMatchObject({ order_id: order.order_id, can_cancel: true });
    expect(ev.find((e) => e.data.status === "PREPARING")!.data.can_cancel).toBe(false);
  });

  it("a cancel made while the stream is open shows up as CANCELLED and the stream ends", async () => {
    const a = await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru" });
    const order = await buy(a.user);
    let cancelled = false;
    const res = await get(a.token, order.order_id, { sleep: fastSleep(async () => { if (!cancelled) { cancelled = true; await cancelOrder(ctx, a.user, { order_id: order.order_id }); } }), maxMs: 10 * 60_000 });
    const ev = parse(await res.text());
    expect(ev.filter((e) => e.event === "status").map((e) => e.data.status)).toEqual(["PLACED", "CANCELLED"]);
    expect(ev.at(-1)).toEqual({ event: "done", data: { status: "CANCELLED" } });
  });

  it("an order that is already delivered gives one status and done", async () => {
    const a = await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru" });
    const order = await buy(a.user);
    clock.now = new Date(clock.now.getTime() + 10 * 60_000);
    const ev = parse(await (await get(a.token, order.order_id, { sleep: fastSleep() })).text());
    expect(ev.map((e) => e.event)).toEqual(["status", "done"]);
    expect(ev[0]!.data.status).toBe("DELIVERED");
  });

  it("asks the client to reconnect before the platform time limit instead of being cut off", async () => {
    const a = await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru" });
    const order = await buy(a.user);
    const ev = parse(await (await get(a.token, order.order_id, { sleep: fastSleep(), maxMs: 5_000, pollMs: 1000 })).text());
    expect(ev.at(-1)!.event).toBe("reconnect");
    expect(ev.some((e) => e.event === "done")).toBe(false);
  });
});
