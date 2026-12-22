import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { ServiceError } from "../policy/errors";
import { rateLimits } from "../db/schema";
import type { Ctx } from "./context";

/** Generous on purpose: eval harnesses create one user per test case and burst hard. */
export const EVAL_TOKEN_LIMIT_PER_HOUR = 300;
const WINDOW_MS = 60 * 60 * 1000;

/** Stable, non-reversible key for a client IP (we do not store raw IPs). */
export function clientKey(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = fwd || req.headers.get("x-real-ip")?.trim() || "unknown";
  return createHash("sha256").update(ip).digest("hex").slice(0, 16);
}

/**
 * Counts one hit for `key` in the current fixed hourly window with a single atomic upsert (safe under concurrency)
 * and throws RATE_LIMITED once the count passes `limit`.
 */
export async function hitRateLimit(ctx: Ctx, key: string, limit = EVAL_TOKEN_LIMIT_PER_HOUR): Promise<void> {
  const now = ctx.now().getTime();
  const windowStart = new Date(Math.floor(now / WINDOW_MS) * WINDOW_MS);
  const [row] = await ctx.db
    .insert(rateLimits)
    .values({ key, windowStart, hits: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { hits: sql`${rateLimits.hits} + 1` } })
    .returning({ hits: rateLimits.hits });
  if (row && row.hits > limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((windowStart.getTime() + WINDOW_MS - now) / 1000));
    throw new ServiceError("RATE_LIMITED", `Too many requests (limit ${limit} per hour). Retry in ${retryAfterSeconds}s.`, {
      limit,
      retry_after_seconds: retryAfterSeconds,
    });
  }
}
