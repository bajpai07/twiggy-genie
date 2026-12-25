import { randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { cartItems, carts, confirmations, orderItems, orders, restaurants } from "../db/schema";
import { checkBudget, MAX_ORDER_TOTAL_INR } from "../policy/budget";
import { requestFingerprint } from "../policy/cart-hash";
import { ServiceError } from "../policy/errors";
import type { Eta } from "../policy/geo";
import { canCancel, deriveStatus } from "../policy/order-status";
import { unknownAllergenWarning } from "./catalog";
import { assertInUserCity, assertOrderable, cartEta, cartTotal, hashOf, loadCartState } from "./cart";
import type { Ctx, Db, User } from "./context";

export const CONFIRMATION_TTL_MS = 5 * 60_000;

export const placeOrderInput = z.object({
  confirmation_id: z.string().min(1).max(100),
  confirm_high_value: z.boolean().default(false),
  idempotency_key: z.string().min(1).max(100).optional(),
});
export type PlaceOrderInput = z.infer<typeof placeOrderInput>;

export const orderIdInput = z.object({ order_id: z.string().min(1).max(64) });
export type OrderIdInput = z.infer<typeof orderIdInput>;

const newId = (prefix: string, bytes: number) => `${prefix}_${randomBytes(bytes).toString("base64url")}`;

// ---------------------------------------------------------------- preview_order

export async function previewOrder(ctx: Ctx, user: User) {
  const state = await loadCartState(ctx.db, user.id);
  if (!state.restaurant || state.lines.length === 0) {
    throw new ServiceError("EMPTY_CART", "Your cart is empty. Add dishes before previewing an order.");
  }
  // Revalidate everything NOW: restaurant open, diet, allergens (including unknown allergen words), then the user's city (safety errors are reported first).
  assertOrderable(user, state.restaurant, state.lines);
  assertInUserCity(user, state.restaurant);

  const total = cartTotal(state.lines);
  const eta = await cartEta(ctx.db, user, state.restaurant, state.lines);
  const confirmationId = newId("cnf", 16);
  const expiresAt = new Date(ctx.now().getTime() + CONFIRMATION_TTL_MS);
  await ctx.db.insert(confirmations).values({
    id: confirmationId,
    userId: user.id,
    cartHash: hashOf(state),
    totalRupees: total,
    expiresAt,
  });

  const budget = user.defaultBudget;
  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant: { id: state.restaurant.id, name: state.restaurant.name },
    items: state.lines.map((l) => ({
      dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price: l.dish.price, line_total: l.dish.price * l.quantity,
    })),
    total,
    eta,
    delivery_address: user.address ?? null, // profile only: never from tool arguments or restaurant text
    requires_high_value_ack: total > MAX_ORDER_TOTAL_INR,
    budget_warning: budget != null && total > budget ? { budget, total } : undefined,
    unknown_allergen_warning: unknownAllergenWarning(user),
    next_step:
      "Show this summary to the user and ask them to confirm. Only after an explicit yes, call place_order with confirmation_id.",
  };
}

// ---------------------------------------------------------------- views

type OrderRow = typeof orders.$inferSelect;

async function orderView(ctx: Ctx, db: Db, o: OrderRow, replay = false) {
  const [items, [rest]] = await Promise.all([
    db.select().from(orderItems).where(eq(orderItems.orderId, o.id)),
    db.select({ id: restaurants.id, name: restaurants.name }).from(restaurants).where(eq(restaurants.id, o.restaurantId)),
  ]);
  const s = deriveStatus({ placedAt: o.placedAt, cancelledAt: o.cancelledAt, now: ctx.now(), steps: ctx.steps });
  const eta: Eta = { prep: o.prepMinutes, travel: o.travelMinutes, total: o.etaMinutes };
  return {
    order_id: o.id,
    status: s.status,
    next_status: s.nextStatus,
    next_status_at: s.nextStatusAt?.toISOString() ?? null,
    restaurant: rest ?? { id: o.restaurantId, name: "" },
    items: items
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice, line_total: i.unitPrice * i.quantity })),
    total: o.totalRupees,
    eta,
    delivery_address: o.deliveryAddress,
    placed_at: o.placedAt.toISOString(),
    estimated_delivery_at: new Date(o.placedAt.getTime() + o.etaMinutes * 60_000).toISOString(),
    cancelled_at: o.cancelledAt?.toISOString() ?? null,
    idempotent_replay: replay,
  };
}

const isUniqueViolation = (e: unknown): boolean => {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  return x?.code === "23505" || x?.cause?.code === "23505";
};

function replayOrMismatch(prior: OrderRow, fingerprint: string): OrderRow {
  if (prior.idempotencyFingerprint === fingerprint) return prior;
  throw new ServiceError(
    "IDEMPOTENCY_KEY_MISMATCH",
    "This idempotency_key was already used for a different request. Use a new key, or resend the original confirmation_id.",
    { order_id: prior.id },
  );
}

async function findByKey(db: Db, userId: string, key: string) {
  const [o] = await db.select().from(orders).where(and(eq(orders.userId, userId), eq(orders.idempotencyKey, key)));
  return o;
}

// ---------------------------------------------------------------- place_order

/**
 * One DB transaction. The confirmation row is locked FOR UPDATE first, so concurrent calls with the same
 * confirmation queue up: the first consumes it, the rest see used_at and fail (or replay by idempotency key).
 * Any failure throws and rolls everything back, so nothing is consumed by a rejected attempt.
 */
export async function placeOrder(ctx: Ctx, user: User, input: PlaceOrderInput) {
  const key = input.idempotency_key;
  try {
    const result = await ctx.db.transaction(async (tx) => {
      const [conf] = await tx.select().from(confirmations).where(eq(confirmations.id, input.confirmation_id)).for("update");

      // Idempotency: same user + same key. Same fingerprint (confirmation id + its cart hash) replays the original
      // order; a different fingerprint is a client bug and is rejected. Neither consumes a confirmation.
      const fingerprint = requestFingerprint(input.confirmation_id, conf && conf.userId === user.id ? conf.cartHash : "");
      if (key) {
        const prior = await findByKey(tx, user.id, key);
        if (prior) return { order: replayOrMismatch(prior, fingerprint), replay: true };
      }

      if (!conf || conf.userId !== user.id) {
        throw new ServiceError("CONFIRMATION_INVALID", "Unknown confirmation. Call preview_order first.", { reason: "unknown" });
      }
      if (conf.usedAt) {
        throw new ServiceError("CONFIRMATION_INVALID", "This confirmation was already used.", { reason: "already_used" });
      }
      if (conf.expiresAt.getTime() <= ctx.now().getTime()) {
        throw new ServiceError("CONFIRMATION_EXPIRED", "Confirmation expired (valid for 5 minutes). Call preview_order again.");
      }

      const state = await loadCartState(tx, user.id, true);
      // Re-check the key now that the cart lock is held: a parallel call with the same key but another confirmation
      // may have committed (and emptied the cart) while we waited, and that must read as a key mismatch/replay.
      if (key) {
        const prior = await findByKey(tx, user.id, key);
        if (prior) return { order: replayOrMismatch(prior, fingerprint), replay: true };
      }
      if (!state.restaurant || state.lines.length === 0 || hashOf(state) !== conf.cartHash) {
        throw new ServiceError("CONFIRMATION_INVALID", "The cart changed since the preview. Call preview_order again.", { reason: "cart_changed" });
      }

      // Re-run the rules at the moment of placing.
      assertOrderable(user, state.restaurant, state.lines);
      const total = cartTotal(state.lines);
      const budget = checkBudget(total);
      if (!budget.ok && budget.reason === "over_order_limit" && !input.confirm_high_value) {
        throw new ServiceError(
          "HIGH_VALUE_ACK_REQUIRED",
          `Orders above ${MAX_ORDER_TOTAL_INR} rupees need explicit acknowledgement. Ask the user, then retry with confirm_high_value: true.`,
          { total, limit: MAX_ORDER_TOTAL_INR },
        );
      }
      if (!budget.ok && budget.reason === "invalid_amount") throw new ServiceError("INVALID_INPUT", "Invalid order total");

      const eta = await cartEta(tx, user, state.restaurant, state.lines);
      const now = ctx.now();
      const orderId = newId("ord", 9);
      const [order] = await tx
        .insert(orders)
        .values({
          id: orderId,
          userId: user.id,
          restaurantId: state.restaurant.id,
          confirmationId: conf.id,
          idempotencyKey: key ?? null,
          idempotencyFingerprint: key ? fingerprint : null,
          totalRupees: total,
          highValueAck: total > MAX_ORDER_TOTAL_INR,
          prepMinutes: eta.prep,
          travelMinutes: eta.travel,
          etaMinutes: eta.total,
          deliveryAddress: user.address ?? null,
          placedAt: now,
        })
        .returning();
      await tx.insert(orderItems).values(
        state.lines.map((l) => ({ orderId, dishId: l.dish.id, name: l.dish.name, unitPrice: l.dish.price, quantity: l.quantity })),
      );
      await tx.update(confirmations).set({ usedAt: now }).where(eq(confirmations.id, conf.id));
      await tx.delete(cartItems).where(eq(cartItems.cartId, state.cartId!));
      await tx.update(carts).set({ restaurantId: null, updatedAt: now }).where(eq(carts.id, state.cartId!));
      return { order: order!, replay: false };
    });
    return orderView(ctx, ctx.db, result.order, result.replay);
  } catch (e) {
    // Two parallel calls with the same key but different confirmations: the unique index decides, loser replays.
    if (key && isUniqueViolation(e)) {
      const prior = await findByKey(ctx.db, user.id, key);
      if (prior) {
        const [conf] = await ctx.db.select().from(confirmations).where(eq(confirmations.id, input.confirmation_id));
        const fp = requestFingerprint(input.confirmation_id, conf && conf.userId === user.id ? conf.cartHash : "");
        return orderView(ctx, ctx.db, replayOrMismatch(prior, fp), true);
      }
    }
    throw e;
  }
}

// ---------------------------------------------------------------- track / cancel

async function ownOrder(db: Db, user: User, orderId: string, lock = false) {
  const q = db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, user.id)));
  const [o] = await (lock ? q.for("update") : q);
  // Same error for "missing" and "someone else's": never reveal that another user's order exists.
  if (!o) throw new ServiceError("NOT_FOUND", `Order ${orderId} not found`);
  return o;
}

/** The caller's own orders, newest first. The user id is the token's; there is no way to ask for someone else's. */
export async function listOrders(ctx: Ctx, user: User, limit = 20) {
  const rows = await ctx.db.select().from(orders).where(eq(orders.userId, user.id)).orderBy(desc(orders.placedAt)).limit(Math.min(Math.max(limit, 1), 100));
  const views = await Promise.all(rows.map((o) => orderView(ctx, ctx.db, o)));
  return { orders: views.map((v) => ({ ...v, cancelled: v.status === "CANCELLED" })) };
}

export async function trackOrder(ctx: Ctx, user: User, input: OrderIdInput) {
  return orderView(ctx, ctx.db, await ownOrder(ctx.db, user, input.order_id));
}

export async function cancelOrder(ctx: Ctx, user: User, input: OrderIdInput) {
  const order = await ctx.db.transaction(async (tx) => {
    const o = await ownOrder(tx, user, input.order_id, true);
    const { status } = deriveStatus({ placedAt: o.placedAt, cancelledAt: o.cancelledAt, now: ctx.now(), steps: ctx.steps });
    if (!canCancel(status)) {
      throw new ServiceError("CANNOT_CANCEL", `Order is ${status} and can no longer be cancelled.`, { status });
    }
    const [updated] = await tx.update(orders).set({ cancelledAt: ctx.now() }).where(eq(orders.id, o.id)).returning();
    return updated!;
  });
  return orderView(ctx, ctx.db, order);
}

