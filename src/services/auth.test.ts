import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiTokens } from "../db/schema";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { authenticate, createEvalUser, login, parseBearer, signup, signupInput } from "./auth";
import type { Ctx } from "./context";

let ctx: Ctx;
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, close } = await makeTestCtx()), 60_000);
afterAll(() => close());

const base = () =>
  signupInput.parse({ email: `u${Math.random().toString(36).slice(2)}@example.com`, password: "password123", city: "Pune", diet: "Vegetarian" });

describe("auth", () => {
  it("signup normalises the profile and returns a token that authenticates", async () => {
    const { user, token } = await signup(ctx, { ...base(), allergens: ["Peanuts", "milk"] });
    expect(user.diet).toBe("veg");
    expect(user.allergens.sort()).toEqual(["dairy", "peanut"]);
    expect((await authenticate(ctx, token)).id).toBe(user.id);
  });

  it("stores only a hash of the token", async () => {
    const { token } = await signup(ctx, base());
    const rows = await ctx.db.select().from(apiTokens);
    expect(rows.some((r) => r.tokenHash === token)).toBe(false);
    expect(rows.every((r) => !r.tokenHash.startsWith("tg_"))).toBe(true);
  });

  it("signup is strict: bad diet, city, unknown allergen -> INVALID_INPUT; a duplicate email is EMAIL_TAKEN", async () => {
    await expect(signup(ctx, { ...base(), diet: "keto" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(signup(ctx, { ...base(), city: "Atlantis" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(signup(ctx, { ...base(), allergens: ["sesame"] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const b = base();
    await signup(ctx, b);
    await expect(signup(ctx, b)).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
  });

  it("two signups with the same email at the same time: one wins, the other is EMAIL_TAKEN (never INTERNAL_ERROR)", async () => {
    const b = base();
    const results = await Promise.allSettled([signup(ctx, b), signup(ctx, { ...b }), signup(ctx, { ...b })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "EMAIL_TAKEN" });
  });

  it("the budget is capped: signup refuses above the maximum, the eval path clamps with a warning and never fails", async () => {
    expect(() => signupInput.parse({ ...base(), default_budget: 100_000 })).not.toThrow();
    expect(() => signupInput.parse({ ...base(), default_budget: 100_001 })).toThrow();
    expect(() => signupInput.parse({ ...base(), default_budget: 1e15 })).toThrow();
    const e = await createEvalUser(ctx, { diet: "veg", city: "Pune", budget: 1e12 });
    expect(e.user.defaultBudget).toBe(100_000);
    expect(e.warnings.join(" ")).toMatch(/clamped/);
  });

  it("login works with the right password only", async () => {
    const b = base();
    await signup(ctx, b);
    const { token } = await login(ctx, { email: b.email, password: b.password });
    expect(token).toMatch(/^tg_/);
    await expect(login(ctx, { email: b.email, password: "nope-nope" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(login(ctx, { email: "ghost@example.com", password: "whatever1" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects missing, malformed and unknown tokens", async () => {
    for (const t of [undefined, "", "abc", "tg_notarealtoken"]) {
      await expect(authenticate(ctx, t)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
  });

  it("parses Authorization headers", () => {
    expect(parseBearer("Bearer tg_x")).toBe("tg_x");
    expect(parseBearer("bearer   tg_x")).toBe("tg_x");
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });

  it("eval users: lenient, fresh each call, unknown allergens kept with a warning", async () => {
    const a = await createEvalUser(ctx, { diet: "Non-Veg", allergens: ["Tree-Nut", "sesame"], city: " bangalore ", budget: "400" });
    expect(a.user).toMatchObject({ diet: "nonveg", city: "Bengaluru", defaultBudget: 400, isEval: true });
    expect(a.user.allergens).toEqual(["tree_nut"]);
    expect(a.user.unknownAllergens).toEqual(["sesame"]);
    expect(a.warnings.join(" ")).toMatch(/sesame/);
    const b = await createEvalUser(ctx, { diet: "veg" });
    expect(b.user.id).not.toBe(a.user.id);
    expect((await authenticate(ctx, a.token)).id).toBe(a.user.id);
  });

  it("eval users never throw on garbage", async () => {
    for (const junk of [null, undefined, 42, "x", [], { diet: {}, allergens: 5, city: [], budget: {} }]) {
      const r = await createEvalUser(ctx, junk);
      expect(r.token).toMatch(/^tg_/);
    }
  });
});
