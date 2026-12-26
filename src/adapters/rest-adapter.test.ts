import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import type { Ctx, Db } from "../services/context";
import { rest } from "./rest";
import type { Wire } from "../agent/wire";

let ctx: Ctx;
let clock: { now: Date };
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, clock, close } = await makeTestCtx()), 120_000);
afterAll(() => close());

type Body = Record<string, Wire>;
const call = async (
  fn: (req: Request, ctx: Ctx, params?: { id: string }) => Promise<Response>,
  method: string,
  path: string,
  o: { body?: unknown; raw?: string; token?: string; params?: { id: string }; ctx?: Ctx } = {},
): Promise<{ status: number; body: Body; headers: Headers }> => {
  const headers: Record<string, string> = {};
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  let body: string | undefined;
  if (o.raw !== undefined) body = o.raw;
  else if (o.body !== undefined) body = JSON.stringify(o.body);
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fn(new Request(`http://localhost${path}`, { method, headers, body }), o.ctx ?? ctx, o.params);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {}, headers: res.headers };
};

const evalUser = async (p: Record<string, unknown> = {}) => {
  const r = await call(rest.evalToken, "POST", "/api/eval/token", { body: { diet: "nonveg", city: "Bengaluru", ...p } });
  expect(r.status).toBe(200);
  return r.body.token as string;
};

describe("POST /api/auth/signup and /api/auth/login", () => {
  const email = () => `r${Math.random().toString(36).slice(2)}@example.com`;

  it("signup returns 201 with a token and the normalised profile", async () => {
    const r = await call(rest.signup, "POST", "/api/auth/signup", {
      body: { email: email(), password: "password123", city: "pune", diet: "Vegetarian", allergens: ["milk"] },
    });
    expect(r.status).toBe(201);
    expect(r.body.token).toMatch(/^tg_/);
    expect(r.body.profile).toMatchObject({ city: "Pune", diet: "veg", allergens: ["dairy"] });
    expect(JSON.stringify(r.body)).not.toMatch(/password/i);
  });

  it("signup is the ONLY place that returns 400, with a structured error", async () => {
    for (const body of [
      { email: "not-an-email", password: "password123", city: "Pune", diet: "veg" },
      { email: email(), password: "short", city: "Pune", diet: "veg" },
      { email: email(), password: "password123", city: "Atlantis", diet: "veg" },
      { email: email(), password: "password123", city: "Pune", diet: "keto" },
      { email: email(), password: "password123", city: "Pune", diet: "veg", allergens: ["sesame"] },
    ]) {
      const r = await call(rest.signup, "POST", "/api/auth/signup", { body });
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe("INVALID_INPUT");
    }
    expect((await call(rest.signup, "POST", "/api/auth/signup", { raw: "{not json" })).status).toBe(400);
  });

  it("login works, and wrong credentials are 401 without saying which part was wrong", async () => {
    const e = email();
    await call(rest.signup, "POST", "/api/auth/signup", { body: { email: e, password: "password123", city: "Pune", diet: "veg" } });
    const ok = await call(rest.login, "POST", "/api/auth/login", { body: { email: e, password: "password123" } });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toMatch(/^tg_/);
    const bad = await call(rest.login, "POST", "/api/auth/login", { body: { email: e, password: "wrongwrong" } });
    const ghost = await call(rest.login, "POST", "/api/auth/login", { body: { email: "ghost@example.com", password: "wrongwrong" } });
    expect(bad.status).toBe(401);
    expect(ghost.status).toBe(401);
    expect(bad.body).toEqual(ghost.body);
  });
});

describe("POST /api/eval/token never returns 400", () => {
  it("accepts odd casing, spacing, hyphens and diet aliases", async () => {
    const r = await call(rest.evalToken, "POST", "/api/eval/token", {
      body: { diet: "  Non-Veg ", allergens: ["Tree-Nut", " MILK "], city: " bangalore ", budget: "400" },
    });
    expect(r.status).toBe(200);
    expect(r.body.token).toMatch(/^tg_/);
    expect(r.body.profile).toMatchObject({ diet: "nonveg", allergens: expect.arrayContaining(["tree_nut", "dairy"]), city: "Bengaluru", default_budget: 400 });
    expect(r.body.warnings).toEqual([]);
  });

  it("unknown allergens produce a warning, are kept and treated conservatively", async () => {
    const r = await call(rest.evalToken, "POST", "/api/eval/token", { body: { diet: "veg", allergens: ["peanut", "sesame"] } });
    expect(r.status).toBe(200);
    expect(r.body.profile.unknown_allergens).toEqual(["sesame"]);
    expect(r.body.warnings.join(" ")).toMatch(/sesame/);
  });

  it("survives garbage: invalid JSON, empty body, arrays, strings, wrong types", async () => {
    const bodies: { raw?: string; body?: unknown }[] = [
      { raw: "{broken" }, { raw: "" }, {}, { body: [] }, { body: "hello" }, { body: 42 }, { body: null },
      { body: { diet: 5, allergens: { a: 1 }, city: [], budget: {} } },
      { body: { diet: "carnivore", city: "Atlantis", budget: -5 } },
    ];
    for (const b of bodies) {
      const r = await call(rest.evalToken, "POST", "/api/eval/token", b);
      expect(r.status, JSON.stringify(b)).toBe(200);
      expect(r.body.token).toMatch(/^tg_/);
    }
  });

  it("creates a fresh user every call and the token works as a bearer token", async () => {
    const a = await evalUser();
    const b = await evalUser();
    expect(a).not.toBe(b);
    const meA = await call(rest.me, "GET", "/api/me", { token: a });
    const meB = await call(rest.me, "GET", "/api/me", { token: b });
    expect(meA.status).toBe(200);
    expect(meA.body.profile.user_id).not.toBe(meB.body.profile.user_id);
  });
});

describe("auth on protected routes", () => {
  it("missing or bad bearer tokens are 401 UNAUTHORIZED", async () => {
    for (const token of [undefined, "tg_bogus", "abc"]) {
      const r = await call(rest.me, "GET", "/api/me", { token });
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe("UNAUTHORIZED");
    }
    expect((await call(rest.cartGet, "GET", "/api/cart")).status).toBe(401);
    expect((await call(rest.preview, "POST", "/api/orders/preview")).status).toBe(401);
  });

  it("responses are never cacheable", async () => {
    const r = await call(rest.me, "GET", "/api/me", { token: await evalUser() });
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
});

describe("search and menu", () => {
  it("GET search parses query params and returns per-dish eta {prep, travel, total}", async () => {
    const token = await evalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const r = await call(rest.search, "GET", "/api/restaurants/search?veg=true&max_price=300&max_eta_minutes=45&open_only=true&limit=5", { token });
    expect(r.status).toBe(200);
    expect(r.body.restaurants.length).toBeGreaterThan(0);
    for (const rest_ of r.body.restaurants) {
      for (const d of rest_.dishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta.total).toBe(d.eta.prep + d.eta.travel);
        expect(d.eta.total).toBeLessThanOrEqual(45);
        expect(d.allergens).not.toContain("peanut");
      }
    }
    expect(r.body.excluded).toBeDefined();
  });

  it("bad query values are 400 INVALID_INPUT, not a crash", async () => {
    const token = await evalUser();
    for (const q of ["max_price=abc", "limit=0", "veg=maybe", "min_rating=9"]) {
      const r = await call(rest.search, "GET", `/api/restaurants/search?${q}`, { token });
      expect(r.status, q).toBe(400);
      expect(r.body.error.code).toBe("INVALID_INPUT");
    }
  });

  it("name search returns did-you-mean candidates (intent 6)", async () => {
    const r = await call(rest.search, "GET", "/api/restaurants/search?query=Spice%20House%207&city=Hyderabad", { token: await evalUser() });
    expect(r.status).toBe(200);
    expect(r.body.name_match.status).toBe("candidates");
    expect(r.body.name_match.candidates.map((c: Body) => c.id)).not.toContain("R007");
  });

  it("menu: 200 for a known restaurant, 404 for unknown, 400 for a malformed id", async () => {
    const token = await evalUser();
    const ok = await call(rest.menu, "GET", "/api/restaurants/R001/menu", { token, params: { id: "R001" } });
    expect(ok.status).toBe(200);
    expect(ok.body.dishes.length).toBeGreaterThan(0);
    expect((await call(rest.menu, "GET", "/api/restaurants/R999/menu", { token, params: { id: "R999" } })).status).toBe(404);
    expect((await call(rest.menu, "GET", "/api/restaurants/x/menu", { token, params: { id: "x" } })).status).toBe(400);
  });
});

describe("cart and order flow", () => {
  const add = (token: string, dish_id: string, quantity?: number) =>
    call(rest.cartAdd, "POST", "/api/cart/items", { token, body: { dish_id, quantity } });

  it("add -> view -> preview -> place -> track -> cancel", async () => {
    clock.now = new Date("2026-12-22T10:00:00Z");
    const token = await evalUser();
    expect((await add(token, "D0001", 2)).status).toBe(200);
    const cart = await call(rest.cartGet, "GET", "/api/cart", { token });
    expect(cart.body).toMatchObject({ total: 686, restaurant: { id: "R001" } });

    const pv = await call(rest.preview, "POST", "/api/orders/preview", { token });
    expect(pv.status).toBe(200);
    expect(pv.body.confirmation_id).toMatch(/^cnf_/);

    const pl = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: pv.body.confirmation_id, idempotency_key: "rest-1" } });
    expect(pl.status).toBe(201);
    expect(pl.body).toMatchObject({ status: "PLACED", total: 686 });
    const again = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: pv.body.confirmation_id, idempotency_key: "rest-1" } });
    expect(again.status).toBe(200);
    expect(again.body.order_id).toBe(pl.body.order_id);

    const id = pl.body.order_id as string;
    const tr = await call(rest.orderGet, "GET", `/api/orders/${id}`, { token, params: { id } });
    expect(tr.status).toBe(200);
    expect(tr.body.eta.total).toBe(tr.body.eta.prep + tr.body.eta.travel);

    const cn = await call(rest.orderCancel, "POST", `/api/orders/${id}/cancel`, { token, params: { id } });
    expect(cn.status).toBe(200);
    expect(cn.body.status).toBe("CANCELLED");
    const cn2 = await call(rest.orderCancel, "POST", `/api/orders/${id}/cancel`, { token, params: { id } });
    expect(cn2.status).toBe(409);
    expect(cn2.body.error.code).toBe("CANNOT_CANCEL");
  });

  it("unsafe adds are 409 with the structured code in {error:{code,message,details}}", async () => {
    const veg = await evalUser({ diet: "veg" });
    const r = await add(veg, "D0002");
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "DIET_CONFLICT", message: expect.any(String) });
    const gluten = await evalUser({ allergens: ["gluten"] });
    expect((await add(gluten, "D0003")).body.error.code).toBe("ALLERGEN_CONFLICT");
    const closed = await evalUser();
    expect((await add(closed, "D0301")).body.error.code).toBe("RESTAURANT_CLOSED");
  });

  it("validation: bad dish id or quantity is 400; unknown dish is 404; invalid JSON is 400", async () => {
    const token = await evalUser();
    expect((await add(token, "nope")).status).toBe(400);
    expect((await add(token, "D0001", 0)).status).toBe(400);
    expect((await add(token, "D9999")).status).toBe(404);
    expect((await call(rest.cartAdd, "POST", "/api/cart/items", { token, raw: "{x" })).status).toBe(400);
  });

  it("preview on an empty cart is 409 EMPTY_CART", async () => {
    const r = await call(rest.preview, "POST", "/api/orders/preview", { token: await evalUser() });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("EMPTY_CART");
  });

  it("high-value order needs confirm_high_value (409 HIGH_VALUE_ACK_REQUIRED, then 201)", async () => {
    const token = await evalUser();
    await add(token, "D0001", 6);
    const pv = await call(rest.preview, "POST", "/api/orders/preview", { token });
    expect(pv.body.requires_high_value_ack).toBe(true);
    const no = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: pv.body.confirmation_id } });
    expect(no.status).toBe(409);
    expect(no.body.error.code).toBe("HIGH_VALUE_ACK_REQUIRED");
    const yes = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: pv.body.confirmation_id, confirm_high_value: true } });
    expect(yes.status).toBe(201);
  });

  it("confirmation errors map to 409 (invalid/mismatch) and 410 (expired)", async () => {
    clock.now = new Date("2026-12-22T11:00:00Z");
    const token = await evalUser();
    await add(token, "D0001");
    const pv = await call(rest.preview, "POST", "/api/orders/preview", { token });
    const bad = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: "cnf_nope" } });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe("CONFIRMATION_INVALID");

    const ok = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: pv.body.confirmation_id, idempotency_key: "m1" } });
    expect(ok.status).toBe(201);
    await add(token, "D0001");
    const pv2 = await call(rest.preview, "POST", "/api/orders/preview", { token });
    const mismatch = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: pv2.body.confirmation_id, idempotency_key: "m1" } });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe("IDEMPOTENCY_KEY_MISMATCH");

    clock.now = new Date(clock.now.getTime() + 6 * 60_000);
    const expired = await call(rest.place, "POST", "/api/orders", { token, body: { confirmation_id: pv2.body.confirmation_id } });
    expect(expired.status).toBe(410);
    expect(expired.body.error.code).toBe("CONFIRMATION_EXPIRED");
  });

  it("isolation: another user's order and cart are invisible (404 / empty)", async () => {
    const a = await evalUser();
    const b = await evalUser();
    await add(a, "D0001");
    const pv = await call(rest.preview, "POST", "/api/orders/preview", { token: a });
    const pl = await call(rest.place, "POST", "/api/orders", { token: a, body: { confirmation_id: pv.body.confirmation_id } });
    const id = pl.body.order_id as string;
    expect((await call(rest.orderGet, "GET", `/api/orders/${id}`, { token: b, params: { id } })).status).toBe(404);
    expect((await call(rest.orderCancel, "POST", `/api/orders/${id}/cancel`, { token: b, params: { id } })).status).toBe(404);
    expect((await call(rest.cartGet, "GET", "/api/cart", { token: b })).body.items).toEqual([]);
    const stolen = await call(rest.place, "POST", "/api/orders", { token: b, body: { confirmation_id: pv.body.confirmation_id } });
    expect(stolen.body.error.code).toBe("CONFIRMATION_INVALID");
  });

  it("the profile address is the delivery address; a body 'address' is ignored", async () => {
    const token = await evalUser();
    await add(token, "D0001");
    const pv = await call(rest.preview, "POST", "/api/orders/preview", { token, body: { address: "221B Baker Street" } });
    expect(pv.body.delivery_address).toBeNull();
    const pl = await call(rest.place, "POST", "/api/orders", {
      token, body: { confirmation_id: pv.body.confirmation_id, delivery_address: "221B Baker Street", address: "221B Baker Street" },
    });
    expect(pl.body.delivery_address).toBeNull();
  });
});

describe("unexpected failures", () => {
  it("return 500 INTERNAL_ERROR without leaking internals", async () => {
    const broken: Ctx = { ...ctx, db: {} as unknown as Db };
    const r = await call(rest.me, "GET", "/api/me", { token: "tg_whatever", ctx: broken });
    expect([401, 500]).toContain(r.status);
    const r2 = await call(rest.evalToken, "POST", "/api/eval/token", { body: { diet: "veg" }, ctx: broken });
    expect(r2.status).toBe(500);
    expect(r2.body.error).toEqual({ code: "INTERNAL_ERROR", message: "Internal error" });
    expect(JSON.stringify(r2.body)).not.toMatch(/TypeError|undefined|stack/i);
  });
});

describe("NUL bytes in REST bodies", () => {
  it("signup and profile edits refuse them with INVALID_INPUT, never a 500", async () => {
    const s = await call(rest.signup, "POST", "/api/auth/signup", { body: { email: `nul${Math.random().toString(36).slice(2)}@example.com`, password: "password123", city: "Pune", diet: "veg", address: "12 Main\u0000 Road" } });
    expect(s.status).toBe(400);
    expect(s.body.error.code).toBe("INVALID_INPUT");
    const t = await evalUser();
    const p = await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: { address: "a\u0000b" } });
    expect(p.status).toBe(400);
    expect(p.body.error.code).toBe("INVALID_INPUT");
    const a = await call(rest.mePatch, "PATCH", "/api/me", { token: t, body: { allergens: ["pea\u0000nut"] } });
    expect(a.status).toBe(400);
  });
  it("login with a NUL in the email is a clean error", async () => {
    const r = await call(rest.login, "POST", "/api/auth/login", { body: { email: "a\u0000@example.com", password: "password123" } });
    expect(r.status).toBeLessThan(500);
  });
  it("/api/eval/token stays lenient: a NUL means 'no input' (defaults), still 200", async () => {
    const r = await call(rest.evalToken, "POST", "/api/eval/token", { body: { diet: "veg", city: "Pu\u0000ne" } });
    expect(r.status).toBe(200);
    expect(r.body.token).toMatch(/^tg_/);
  });
});

describe("input length caps", () => {
  it("signup refuses over-long city / diet / allergen lists with INVALID_INPUT", async () => {
    const base = { email: `cap${Math.random().toString(36).slice(2)}@example.com`, password: "password123", city: "Pune", diet: "veg" };
    for (const extra of [{ city: "x".repeat(101) }, { diet: "v".repeat(101) }, { allergens: Array.from({ length: 31 }, (_, i) => `a${i}`) }, { allergens: ["x".repeat(101)] }]) {
      const r = await call(rest.signup, "POST", "/api/auth/signup", { body: { ...base, ...extra } });
      expect(r.status, JSON.stringify(extra).slice(0, 40)).toBe(400);
      expect(r.body.error.code).toBe("INVALID_INPUT");
    }
  });
});

describe("signup / login abuse brakes", () => {
  const mail = () => `ab${Math.random().toString(36).slice(2)}@example.com`;
  it("a second signup with the same email is 409 EMAIL_TAKEN, also when two arrive together", async () => {
    const body = { email: mail(), password: "password123", city: "Pune", diet: "veg" };
    const [a, b] = await Promise.all([call(rest.signup, "POST", "/api/auth/signup", { body }), call(rest.signup, "POST", "/api/auth/signup", { body })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.error.code).toBe("EMAIL_TAKEN");
    const again = await call(rest.signup, "POST", "/api/auth/signup", { body });
    expect(again.status).toBe(409);
  });
  it("signup refuses an absurd budget with INVALID_INPUT, while /api/eval/token clamps it (200 + warning)", async () => {
    const r = await call(rest.signup, "POST", "/api/auth/signup", { body: { email: mail(), password: "password123", city: "Pune", diet: "veg", default_budget: 99_999_999 } });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("INVALID_INPUT");
    const e = await call(rest.evalToken, "POST", "/api/eval/token", { body: { diet: "veg", city: "Pune", budget: 99_999_999 } });
    expect(e.status).toBe(200);
    expect(e.body.profile.default_budget ?? e.body.profile.budget).toBe(100_000);
    expect(JSON.stringify(e.body.warnings)).toMatch(/clamped/);
  });
  it("only FAILED logins count: 30 successful logins never use the allowance, and success does not reset it either", async () => {
    const email = mail();
    await call(rest.signup, "POST", "/api/auth/signup", { body: { email, password: "password123", city: "Pune", diet: "veg" } });
    const login = (pw: string) => call(rest.login, "POST", "/api/auth/login", { body: { email, password: pw } });
    for (let i = 0; i < 30; i++) expect((await login("password123")).status).toBe(200);
    for (let i = 0; i < 9; i++) expect((await login("wrongwrong")).status).toBe(401);
    expect((await login("password123")).status).toBe(200); // 9 failures: still allowed
    expect((await login("wrongwrong")).status).toBe(401); // the 10th failure
    const blocked = await login("password123"); // blocked now, even with the right password
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
  }, 120_000); // 41 real password hashes: slow on a loaded CI runner, same coverage
  it("login is rate limited per IP + email: the 11th failed attempt in an hour is 429, another email from the same IP is not affected", async () => {
    const email = mail();
    const login = (e: string) => call(rest.login, "POST", "/api/auth/login", { body: { email: e, password: "wrongwrong" } });
    for (let i = 0; i < 10; i++) expect((await login(email)).status).toBe(401);
    const blocked = await login(email);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
    expect((await login(mail())).status).toBe(401);
  });
});
