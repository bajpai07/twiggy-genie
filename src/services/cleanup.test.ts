import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { users } from "../db/schema";
import { createEvalUser } from "./auth";
import { addToCart, addToCartInput } from "./cart";
import { cleanupEvalUsers } from "./cleanup";
import { placeOrder, previewOrder } from "./orders";
import type { Ctx } from "./context";

let ctx: Ctx;
let clock: { now: Date };
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, clock, close } = await makeTestCtx()), 120_000);
afterAll(async () => close?.());

describe("cleanupEvalUsers", () => {
  it("deletes only old eval users without orders", async () => {
    const day = 86_400_000;
    const t0 = new Date();
    clock.now = new Date(t0.getTime() - 10 * day);
    const oldIdle = (await createEvalUser(ctx, { diet: "nonveg" })).user;
    const oldWithOrder = (await createEvalUser(ctx, { diet: "nonveg" })).user;
    await addToCart(ctx, oldWithOrder, addToCartInput.parse({ dish_id: "D0001", quantity: 1 }));
    const p = await previewOrder(ctx, oldWithOrder);
    await placeOrder(ctx, oldWithOrder, { confirmation_id: p.confirmation_id, confirm_high_value: false });
    clock.now = new Date(t0.getTime() - 2 * day);
    const recent = (await createEvalUser(ctx, { diet: "nonveg" })).user;
    // Backdate created_at (the service stamps real time).
    await ctx.db.update(users).set({ createdAt: new Date(t0.getTime() - 10 * day) }).where(eq(users.id, oldIdle.id));
    await ctx.db.update(users).set({ createdAt: new Date(t0.getTime() - 10 * day) }).where(eq(users.id, oldWithOrder.id));

    const dry = await cleanupEvalUsers(ctx.db, t0, 7, true);
    expect(dry.users).toBeGreaterThanOrEqual(1);
    expect(await ctx.db.select().from(users).where(eq(users.id, oldIdle.id))).toHaveLength(1);

    await cleanupEvalUsers(ctx.db, t0, 7);
    expect(await ctx.db.select().from(users).where(eq(users.id, oldIdle.id))).toHaveLength(0);
    expect(await ctx.db.select().from(users).where(eq(users.id, oldWithOrder.id))).toHaveLength(1);
    expect(await ctx.db.select().from(users).where(eq(users.id, recent.id))).toHaveLength(1);
  });
});
