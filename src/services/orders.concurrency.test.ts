import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmations, orders } from "../db/schema";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { createEvalUser } from "./auth";
import { addToCart, addToCartInput } from "./cart";
import type { Ctx, User } from "./context";
import { placeOrder, placeOrderInput, previewOrder } from "./orders";

/**
 * Concurrency tests for place_order.
 *
 * PGlite is a single-connection in-process Postgres: it serialises everything, so it CANNOT prove that
 * the FOR UPDATE lock works. The strongest tests therefore only run against a real Neon branch
 * (TEST_DATABASE_URL); on PGlite they are skipped, and CI shows them as skipped, not passed.
 */
const onNeon = !!process.env.TEST_DATABASE_URL;

let ctx: Ctx;
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, close } = await makeTestCtx()), 60_000);
afterAll(() => close());

const mkUser = async (): Promise<User> => (await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru" })).user;
const place = (u: User, o: Record<string, unknown>) => placeOrder(ctx, u, placeOrderInput.parse(o));
async function ready() {
  const u = await mkUser();
  await addToCart(ctx, u, addToCartInput.parse({ dish_id: "D0001", quantity: 1 }));
  return { u, preview: await previewOrder(ctx, u) };
}
const orderCount = async (u: User) => (await ctx.db.select().from(orders).where(eq(orders.userId, u.id))).length;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!onNeon)("place_order concurrency on a real Postgres (Neon test branch)", () => {
  it("10 parallel place_order calls with ONE confirmation create exactly one order", async () => {
    const { u, preview } = await ready();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => place(u, { confirmation_id: preview.confirmation_id })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "CONFIRMATION_INVALID" });
    }
    expect(await orderCount(u)).toBe(1);
  });

  it("parallel calls with DIFFERENT idempotency keys but one confirmation still create one order", async () => {
    const { u, preview } = await ready();
    const results = await Promise.allSettled(
      ["a", "b", "c", "d"].map((k) => place(u, { confirmation_id: preview.confirmation_id, idempotency_key: k })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await orderCount(u)).toBe(1);
  });

  it("10 parallel calls with the SAME idempotency key all return the same order id", async () => {
    const { u, preview } = await ready();
    const rs = await Promise.all(
      Array.from({ length: 10 }, () => place(u, { confirmation_id: preview.confirmation_id, idempotency_key: "same" })),
    );
    expect(new Set(rs.map((r) => r.order_id)).size).toBe(1);
    expect(await orderCount(u)).toBe(1);
  });

  it("same key with two DIFFERENT confirmations in parallel: one order, the loser gets IDEMPOTENCY_KEY_MISMATCH", async () => {
    const u = await mkUser();
    await addToCart(ctx, u, addToCartInput.parse({ dish_id: "D0001", quantity: 1 }));
    const pA = await previewOrder(ctx, u);
    const pB = await previewOrder(ctx, u);
    const results = await Promise.allSettled([
      place(u, { confirmation_id: pA.confirmation_id, idempotency_key: "race" }),
      place(u, { confirmation_id: pB.confirmation_id, idempotency_key: "race" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: "IDEMPOTENCY_KEY_MISMATCH" });
    expect(await orderCount(u)).toBe(1);
  });

  it("deterministic lock proof: place_order WAITS while another transaction holds the confirmation row", async () => {
    const { u, preview } = await ready();
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockedP = new Promise<void>((r) => (locked = r));

    const holder = ctx.db.transaction(async (tx) => {
      await tx.select().from(confirmations).where(eq(confirmations.id, preview.confirmation_id)).for("update");
      locked();
      await released;
    });
    await lockedP;

    let settled = false;
    const p = place(u, { confirmation_id: preview.confirmation_id }).finally(() => (settled = true));
    await sleep(1500);
    expect(settled).toBe(false); // blocked on FOR UPDATE: proves place_order takes the row lock

    release();
    await holder;
    await expect(p).resolves.toMatchObject({ status: "PLACED" });
    expect(await orderCount(u)).toBe(1);
  }, 30_000);
});

describe.skipIf(onNeon)("place_order concurrency (in-memory PGlite)", () => {
  it("is skipped here: PGlite serialises queries, so only a real Postgres can prove the lock", () => {
    expect(onNeon).toBe(false);
  });
});
