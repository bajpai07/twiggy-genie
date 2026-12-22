import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { rest } from "../adapters/rest";
import { clientKey, hitRateLimit } from "./rate-limit";
import type { Ctx } from "./context";

const run = randomUUID().slice(0, 8); // keys are unique per run: a shared Neon test branch keeps rows between runs
const burstIp = `burst-${run}`;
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
    expect((await rest.evalToken(evalReq(`other-ip-${run}`), ctx)).status).toBe(200);
  }, 120_000);

  it("clientKey hashes the first forwarded IP and never contains it", () => {
    const k = clientKey(evalReq("203.0.113.9, 10.0.0.1"));
    expect(k).toMatch(/^[0-9a-f]{16}$/);
    expect(k).toBe(clientKey(evalReq("203.0.113.9")));
  });
});
