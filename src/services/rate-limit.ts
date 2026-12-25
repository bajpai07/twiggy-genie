import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { and, eq, sql } from "drizzle-orm";
import { ServiceError } from "../policy/errors";
import { rateLimits } from "../db/schema";
import type { Ctx } from "./context";

/** Generous on purpose: eval harnesses create one user per test case and burst hard. */
export const EVAL_TOKEN_LIMIT_PER_HOUR = 300;
/** FAILED login attempts per client IP and email per hour. Successful logins never count. */
export const LOGIN_LIMIT_PER_HOUR = 10;
const WINDOW_MS = 60 * 60 * 1000;

/** Strips an optional port / brackets and returns a canonical IP, or null when the text is not an IP address. */
export function parseIp(raw: string | null | undefined): string | null {
  let v = raw?.trim();
  if (!v || v.length > 64) return null;
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracket) v = bracket[1]!;
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(v)) v = v.slice(0, v.lastIndexOf(":"));
  const kind = isIP(v);
  if (kind === 4) return v;
  if (kind !== 6) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(v); // IPv4-mapped IPv6 is the same client as the IPv4
  if (mapped && isIP(mapped[1]!) === 4) return mapped[1]!;
  // One IPv6 customer owns a whole /64, so rate limit by /64: rotating the low bits must not mint new buckets.
  const groups = expandIpv6(v);
  return groups ? `${groups.slice(0, 4).join(":")}::/64` : null;
}

function expandIpv6(v: string): string[] | null {
  const [head = "", tail, extra] = v.toLowerCase().split("::");
  if (extra !== undefined) return null;
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const missing = 8 - h.length - t.length;
  if (tail === undefined ? h.length !== 8 : missing < 0) return null;
  const all = [...h, ...Array<string>(tail === undefined ? 0 : missing).fill("0"), ...t];
  return all.length === 8 ? all.map((g) => g.replace(/^0+(?=.)/, "")) : null;
}

/**
 * The client IP as Vercel presents it: first entry of x-forwarded-for (Vercel overwrites this header with the real
 * client address and never forwards a client-supplied one), then x-real-ip. Entries that are not valid IPs are skipped,
 * so garbage in the header cannot create arbitrary buckets. Returns null when no usable IP exists.
 */
export function clientIp(req: Request): string | null {
  const first = req.headers.get("x-forwarded-for")?.split(",")[0];
  return parseIp(first) ?? parseIp(req.headers.get("x-real-ip"));
}

/** Stable, non-reversible key for a client (we do not store raw IPs). Requests with no usable IP share one "unknown" bucket. */
export function clientKey(req: Request): string {
  return createHash("sha256").update(clientIp(req) ?? "unknown").digest("hex").slice(0, 16);
}

const limited = (limit: number, windowStart: Date, now: number) => {
  const retryAfterSeconds = Math.max(1, Math.ceil((windowStart.getTime() + WINDOW_MS - now) / 1000));
  return new ServiceError("RATE_LIMITED", `Too many requests (limit ${limit} per hour). Retry in ${retryAfterSeconds}s.`, { limit, retry_after_seconds: retryAfterSeconds });
};

/** Throws RATE_LIMITED if `key` has already used up `limit` hits in this window, WITHOUT counting a hit (pair with hitRateLimit on the events that should count). */
export async function assertNotRateLimited(ctx: Ctx, key: string, limit: number): Promise<void> {
  const now = ctx.now().getTime();
  const windowStart = new Date(Math.floor(now / WINDOW_MS) * WINDOW_MS);
  const [row] = await ctx.db.select({ hits: rateLimits.hits }).from(rateLimits).where(and(eq(rateLimits.key, key), eq(rateLimits.windowStart, windowStart)));
  if (row && row.hits >= limit) throw limited(limit, windowStart, now);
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
  if (row && row.hits > limit) throw limited(limit, windowStart, now);
}
