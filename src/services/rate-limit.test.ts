import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { rest } from "../adapters/rest";
import { clientIp, clientKey, hitRateLimit } from "./rate-limit";
import type { Ctx } from "./context";

const run = randomUUID().slice(0, 8); // keys are unique per run: a shared Neon test branch keeps rows between runs
const rnd = () => `198.${18 + Math.floor(Math.random() * 2)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`; // unique per run on a shared Neon branch
const burstIp = rnd();
let ctx: Ctx;
let clock: { now: Date };
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, clock, close } = await makeTestCtx()), 120_000);
afterAll(async () => close?.());

const evalReq = (ip: string) =>
  new Request("http://localhost/api/eval/token", { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify({ diet: "veg" }) });

describe("rate limit", () => {
  it("allows exactly `limit` hits per window, then RATE_LIMITED with retry details", async () => {
    clock.now = new Date("2030-01-01T10:10:00Z");
    for (let i = 0; i < 5; i++) await hitRateLimit(ctx, `t1-${run}`, 5);
    await expect(hitRateLimit(ctx, `t1-${run}`, 5)).rejects.toMatchObject({ code: "RATE_LIMITED", details: { limit: 5, retry_after_seconds: 3000 } });
  });

  it("is per key and resets in the next hourly window", async () => {
    clock.now = new Date("2030-01-01T10:10:00Z");
    await hitRateLimit(ctx, `t2-${run}`, 1);
    await hitRateLimit(ctx, `other-${run}`, 1);
    clock.now = new Date("2030-01-01T11:00:01Z");
    await hitRateLimit(ctx, `t2-${run}`, 1);
  });

  it("counts correctly under 20 parallel hits (atomic upsert)", async () => {
    clock.now = new Date("2030-01-02T10:00:00Z");
    const rs = await Promise.allSettled(Array.from({ length: 20 }, () => hitRateLimit(ctx, `par-${run}`, 12)));
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(12);
  });

  it("does not block a normal test burst of 100 eval tokens; 429 only past 300 from one IP", async () => {
    clock.now = new Date("2030-01-03T10:00:00Z");
    for (let i = 0; i < 100; i++) expect((await rest.evalToken(evalReq(burstIp), ctx)).status).toBe(200);
    for (let i = 0; i < 200; i++) await hitRateLimit(ctx, `eval_token:${clientKey(evalReq(burstIp))}`);
    const res = await rest.evalToken(evalReq(burstIp), ctx);
    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe("RATE_LIMITED");
    expect((await rest.evalToken(evalReq(rnd()), ctx)).status).toBe(200);
  }, 120_000);

  it("clientKey hashes the first forwarded IP and never contains it", () => {
    const k = clientKey(evalReq("203.0.113.9, 10.0.0.1"));
    expect(k).toMatch(/^[0-9a-f]{16}$/);
    expect(k).toBe(clientKey(evalReq("203.0.113.9")));
  });
});

describe("client IP derivation (Vercel headers)", () => {
  const req = (h: Record<string, string>) => new Request("http://localhost/api/eval/token", { method: "POST", headers: h });
  const key = (h: Record<string, string>) => clientKey(req(h));

  it("uses the first x-forwarded-for entry on a multi-hop chain, not the proxies after it", () => {
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.7, 10.0.0.1, 172.16.0.5" }))).toBe("203.0.113.7");
    expect(key({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })).toBe(key({ "x-forwarded-for": "203.0.113.7, 192.0.2.99, 10.9.9.9" }));
  });

  it("different clients behind the same proxy chain get different buckets", () => {
    expect(key({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })).not.toBe(key({ "x-forwarded-for": "203.0.113.8, 10.0.0.1" }));
  });

  it("falls back to x-real-ip when x-forwarded-for is missing or has no valid first entry", () => {
    expect(clientIp(req({ "x-real-ip": "198.51.100.4" }))).toBe("198.51.100.4");
    expect(clientIp(req({ "x-forwarded-for": "", "x-real-ip": "198.51.100.4" }))).toBe("198.51.100.4");
    expect(clientIp(req({ "x-forwarded-for": "unknown, 10.0.0.1", "x-real-ip": "198.51.100.4" }))).toBe("198.51.100.4");
  });

  it("garbage or oversized spoof values never become their own bucket", () => {
    for (const bad of ["'; DROP TABLE users;--", "999.1.1.1", "a".repeat(5000), "<script>", "1.2.3", "::g"]) {
      expect(clientIp(req({ "x-forwarded-for": bad }))).toBeNull();
      expect(key({ "x-forwarded-for": bad })).toBe(key({})); // all junk shares the single "unknown" bucket, it cannot mint fresh ones
    }
  });

  it("strips ports and IPv6 brackets, and treats IPv4-mapped IPv6 as the IPv4 client", () => {
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.7:51234" }))).toBe("203.0.113.7");
    expect(clientIp(req({ "x-forwarded-for": "::ffff:203.0.113.7" }))).toBe("203.0.113.7");
    expect(key({ "x-forwarded-for": "[2001:db8:1:2::5]:443" })).toBe(key({ "x-forwarded-for": "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }));
  });

  it("buckets IPv6 by /64: same /64 shares, a different /64 does not", () => {
    expect(key({ "x-forwarded-for": "2001:db8:1:2::1" })).toBe(key({ "x-forwarded-for": "2001:0db8:0001:0002:ffff:ffff:ffff:ffff" }));
    expect(key({ "x-forwarded-for": "2001:db8:1:2::1" })).not.toBe(key({ "x-forwarded-for": "2001:db8:1:3::1" }));
  });

  it("many distinct users do not collapse into one limiter bucket (50 IPs, 50 hits each, none limited at 60)", async () => {
    clock.now = new Date("2030-02-01T10:00:00Z");
    const ips = Array.from({ length: 50 }, (_, i) => `203.0.113.${i + 1}, 10.0.0.1`);
    for (let round = 0; round < 50; round++) {
      await Promise.all(ips.map((ip) => hitRateLimit(ctx, `ipt-${run}:${key({ "x-forwarded-for": ip })}`, 60)));
    }
    // one shared bucket would have gone past 60 long ago
  }, 120_000);
});
