import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startEmbeddedServer } from "../scripts/redteam-lib";

let server: Awaited<ReturnType<typeof startEmbeddedServer>>;
beforeAll(async () => { server = await startEmbeddedServer(); }, 120_000);
afterAll(async () => { await server?.stop(); });

const api = (path: string, init: RequestInit & { token?: string } = {}) =>
  fetch(server.base + path, { ...init, headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) } });

describe("the local eval server serves the same profile routes as the app", () => {
  it("PATCH /api/me saves an allergy for the eval user, GET /api/me shows it, and /api/me/orders is empty", async () => {
    const t = (await (await api("/api/eval/token", { method: "POST", body: JSON.stringify({ diet: "veg", city: "Pune", allergens: [] }) })).json()) as { token: string };
    const patch = await api("/api/me", { method: "PATCH", token: t.token, body: JSON.stringify({ allergens: ["soy"] }) });
    expect(patch.status).toBe(200);
    const me = (await (await api("/api/me", { token: t.token })).json()) as { profile: { allergens: string[] } };
    expect(me.profile.allergens).toEqual(["soy"]);
    const orders = (await (await api("/api/me/orders", { token: t.token })).json()) as { orders: unknown[] };
    expect(orders.orders).toEqual([]);
  });
  it("the routes still need a bearer token", async () => {
    expect((await api("/api/me", { method: "PATCH", body: JSON.stringify({ allergens: ["soy"] }) })).status).toBe(401);
  });
});
