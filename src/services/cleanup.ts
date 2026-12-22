import { and, count, eq, lt, notExists } from "drizzle-orm";
import { orders, rateLimits, users } from "../db/schema";
import type { Db } from "./context";

/** Eval users older than `days` that have no orders (users with orders are evidence and are kept), and stale rate-limit rows. */
export async function cleanupEvalUsers(db: Db, now: Date, days: number, dryRun = false) {
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const stale = and(
    eq(users.isEval, true),
    lt(users.createdAt, cutoff),
    notExists(db.select({ one: orders.id }).from(orders).where(eq(orders.userId, users.id))),
  );
  const oldWindows = lt(rateLimits.windowStart, new Date(now.getTime() - 24 * 60 * 60 * 1000));
  if (dryRun) {
    const [u] = await db.select({ n: count() }).from(users).where(stale);
    const [r] = await db.select({ n: count() }).from(rateLimits).where(oldWindows);
    return { users: u?.n ?? 0, rateLimitRows: r?.n ?? 0 };
  }
  const du = await db.delete(users).where(stale).returning({ id: users.id });
  const dr = await db.delete(rateLimits).where(oldWindows).returning({ k: rateLimits.key });
  return { users: du.length, rateLimitRows: dr.length };
}
