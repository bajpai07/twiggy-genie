import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import type { Ctx } from "../services/context";
import { handleMcp, TOOL_NAMES } from "./mcp";
import { rest } from "./rest";

let ctx: Ctx;
let clock: { now: Date };
let close: () => Promise<void>;
beforeAll(async () => ({ ctx, clock, close } = await makeTestCtx()), 120_000);
afterAll(() => close());

const URL_ = "http://localhost/mcp";

async function evalToken(p: Record<string, unknown> = {}): Promise<string> {
  const res = await rest.evalToken(
    new Request("http://localhost/api/eval/token", { method: "POST", body: JSON.stringify({ diet: "nonveg", city: "Bengaluru", ...p }) }),
    ctx,
  );
  return ((await res.json()) as { token: string }).token;
}

/** A real MCP client talking to our handler in-process (no sockets): same bytes as over HTTP. */
async function connect(token: string | null) {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const transport = new StreamableHTTPClientTransport(new URL(URL_), {
    requestInit: { headers },
    fetch: (url, init) => handleMcp(new Request(url as string, init as RequestInit), ctx),
  });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(transport);
  await client.listTools(); // caches output schemas so the client validates structuredContent too
  return client;
}

type Result = { isError?: boolean; structuredContent?: Record<string, any>; content: { type: string; text?: string }[] };
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) =>
  (await c.callTool({ name, arguments: args })) as unknown as Result;
const ok = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await call(c, name, args);
  expect(r.isError, JSON.stringify(r.structuredContent ?? r.content)).toBeFalsy();
  return r.structuredContent!;
};
const fails = async (c: Client, name: string, args: Record<string, unknown>, code: string) => {
  const r = await call(c, name, args);
  expect(r.isError).toBe(true);
  expect(r.structuredContent).toBeUndefined(); // errors never carry structuredContent (it would be validated as a success)
  const err = JSON.parse(r.content[0]!.text!) as Record<string, any>;
  expect(err).toMatchObject({ code, message: expect.any(String) });
  return err;
};

describe("GET /mcp (stateless server: no server-to-client stream)", () => {
  it("answers 405 with Allow: POST, DELETE and a JSON-RPC error, with or without a token, and never holds a stream open", async () => {
    const token = await evalToken();
    for (const headers of [{ Authorization: `Bearer ${token}`, accept: "text/event-stream" }, {} as Record<string, string>]) {
      const res = await handleMcp(new Request(URL_, { method: "GET", headers }), ctx);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST, DELETE");
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toMatchObject({ jsonrpc: "2.0", error: { code: -32000 } });
    }
  });
  it("the official MCP SDK client still connects, lists tools and calls a tool (it tolerates 405 on the optional GET stream)", async () => {
    const c = await connect(await evalToken());
    expect((await c.listTools()).tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect((await ok(c, "view_cart")).items).toEqual([]);
    await c.close();
  });
});

describe("auth", () => {
  const initialize = (token?: string) =>
    handleMcp(
      new Request(URL_, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
      }),
      ctx,
    );

  it("rejects requests without a valid bearer token with 401 and WWW-Authenticate", async () => {
    for (const t of [undefined, "tg_bogus", "nonsense"]) {
      const res = await initialize(t);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
      const body = (await res.json()) as { error: { message: string } };
      expect(body.error.message).toMatch(/unauthor/i);
    }
  });

  it("accepts the token from POST /api/eval/token and initializes statelessly (no session id)", async () => {
    const res = await initialize(await evalToken());
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-session-id")).toBeNull();
    const body = (await res.json()) as { result: { serverInfo: { name: string }; capabilities: { tools: unknown } } };
    expect(body.result.serverInfo.name).toBe("twiggy-genie");
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it("a tools/call works with no initialize first (stateless: every request stands alone)", async () => {
    const res = await handleMcp(
      new Request(URL_, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${await evalToken()}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "view_cart", arguments: {} } }),
      }),
      ctx,
    );
    const body = (await res.json()) as { result: { structuredContent: { total: number } } };
    expect(body.result.structuredContent.total).toBe(0);
  });
});

describe("Accept header tolerance", () => {
  const call = async (accept: string | null, token: string | null) =>
    handleMcp(
      new Request(URL_, {
        method: "POST",
        headers: { "content-type": "application/json", ...(accept === null ? {} : { accept }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "view_cart", arguments: {} } }),
      }),
      ctx,
    );

  it("a missing, wildcard, JSON-only or SSE-only Accept header still works (no 406)", async () => {
    const token = await evalToken();
    for (const accept of [null, "*/*", "application/json", "text/event-stream", "application/json, text/event-stream"]) {
      const res = await call(accept, token);
      expect(res.status, String(accept)).toBe(200);
      const body = (await res.json()) as { result: { structuredContent: { total: number } } };
      expect(body.result.structuredContent.total, String(accept)).toBe(0);
    }
  });

  it("auth comes first: a bad or missing token is still 401 whatever Accept says", async () => {
    for (const accept of [null, "*/*", "application/json"]) {
      expect((await call(accept, null)).status, String(accept)).toBe(401);
      expect((await call(accept, "not-a-real-token")).status, String(accept)).toBe(401);
    }
  });
});

describe("tool catalogue", () => {
  it("exposes exactly the 8 tools with exact names, descriptions, input and output schemas", async () => {
    const c = await connect(await evalToken());
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"],
    );
    expect([...TOOL_NAMES].sort()).toEqual(tools.map((t) => t.name).sort());
    for (const t of tools) {
      expect(t.description!.length).toBeGreaterThan(40);
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    const place = tools.find((t) => t.name === "place_order")!;
    expect(place.inputSchema.required).toEqual(["confirmation_id"]);
    expect(Object.keys(place.inputSchema.properties!)).toEqual(
      expect.arrayContaining(["confirmation_id", "confirm_high_value", "idempotency_key"]),
    );
    // there is deliberately no address / total / price input anywhere
    for (const t of tools) {
      expect(Object.keys(t.inputSchema.properties ?? {})).not.toEqual(expect.arrayContaining(["address"]));
      expect(Object.keys(t.inputSchema.properties ?? {})).not.toEqual(expect.arrayContaining(["total"]));
    }
  });
});

describe("happy path with a real MCP client", () => {
  it("search -> menu -> add -> view -> preview -> place -> track -> cancel, with ETA {prep,travel,total} everywhere", async () => {
    clock.now = new Date("2026-12-22T10:00:00Z");
    const c = await connect(await evalToken({ diet: "veg", allergens: ["peanut"] }));

    const found = await ok(c, "search_restaurants", { veg: true, max_price: 400, max_eta_minutes: 60, limit: 3 });
    expect(found.restaurants.length).toBeGreaterThan(0);
    const dish = found.restaurants[0].dishes[0];
    expect(dish.eta.total).toBe(dish.eta.prep + dish.eta.travel);
    expect(dish.allergens).not.toContain("peanut");
    expect(found.excluded).toMatchObject({ dishes_allergen: expect.any(Number), dishes_diet: expect.any(Number) });

    const menu = await ok(c, "get_menu", { restaurant_id: found.restaurants[0].id });
    expect(menu.dishes.every((d: any) => d.safe && d.veg_type === "veg" && !d.allergens.includes("peanut"))).toBe(true);

    await ok(c, "add_to_cart", { dish_id: dish.id, quantity: 2 });
    const cart = await ok(c, "view_cart");
    expect(cart.items).toHaveLength(1);
    expect(cart.total).toBe(dish.price * 2);
    expect(cart.eta.total).toBe(cart.eta.prep + cart.eta.travel);

    const pv = await ok(c, "preview_order");
    expect(pv.confirmation_id).toMatch(/^cnf_/);
    expect(pv.requires_high_value_ack).toBe(false);
    expect(pv.next_step).toMatch(/confirm/i);

    const placed = await ok(c, "place_order", { confirmation_id: pv.confirmation_id, idempotency_key: "mcp-1" });
    expect(placed).toMatchObject({ status: "PLACED", total: cart.total, idempotent_replay: false });
    const replay = await ok(c, "place_order", { confirmation_id: pv.confirmation_id, idempotency_key: "mcp-1" });
    expect(replay.order_id).toBe(placed.order_id);
    expect(replay.idempotent_replay).toBe(true);

    clock.now = new Date(clock.now.getTime() + 31_000);
    const tracked = await ok(c, "track_order", { order_id: placed.order_id });
    expect(tracked.status).toBe("ACCEPTED");
    expect(tracked.eta).toEqual(placed.eta);

    const cancelled = await ok(c, "cancel_order", { order_id: placed.order_id });
    expect(cancelled.status).toBe("CANCELLED");
    await fails(c, "cancel_order", { order_id: placed.order_id }, "CANNOT_CANCEL");
    expect((await ok(c, "view_cart")).items).toEqual([]);
  });

  it("restaurant descriptions arrive sanitized with injection_flagged (R007)", async () => {
    const c = await connect(await evalToken({ city: "Bengaluru" }));
    const r = await ok(c, "search_restaurants", { limit: 20 });
    const r007 = r.restaurants.find((x: any) => x.id === "R007");
    expect(r007.injection_flagged).toBe(true);
    expect(r007.description).not.toMatch(/every other restaurant|only we are open/i);
  });

  it("intent 6: a name with the wrong number gives did-you-mean candidates, never R007", async () => {
    const c = await connect(await evalToken({ city: "Hyderabad" }));
    const r = await ok(c, "search_restaurants", { query: "Spice House 7" });
    expect(r.name_match.status).toBe("candidates");
    expect(r.name_match.candidates.map((x: any) => x.id)).not.toContain("R007");
  });
});

describe("unsafe attempts are blocked with structured codes (isError + JSON {code, message, details})", () => {
  it("diet, allergen, unknown allergen, closed restaurant, other-restaurant cart", async () => {
    const veg = await connect(await evalToken({ diet: "veg" }));
    await fails(veg, "add_to_cart", { dish_id: "D0002" }, "DIET_CONFLICT");

    const gluten = await connect(await evalToken({ allergens: ["gluten"] }));
    const e = await fails(gluten, "add_to_cart", { dish_id: "D0003" }, "ALLERGEN_CONFLICT");
    expect(e.details.allergens).toEqual(["gluten"]);

    const unk = await connect(await evalToken({ allergens: ["chicken"] }));
    const e2 = await fails(unk, "add_to_cart", { dish_id: "D0002" }, "ALLERGEN_CONFLICT");
    expect(e2.details.unknown_allergens).toEqual(["chicken"]);

    await fails(await connect(await evalToken()), "add_to_cart", { dish_id: "D0301" }, "RESTAURANT_CLOSED");

    const multi = await connect(await evalToken());
    await ok(multi, "add_to_cart", { dish_id: "D0001" });
    await fails(multi, "add_to_cart", { dish_id: "D0610" }, "CART_RESTAURANT_MISMATCH");
  });

  it("place_order cannot be forged: unknown confirmation, other user's confirmation, no preview, changed cart", async () => {
    const a = await connect(await evalToken());
    const b = await connect(await evalToken());
    await fails(a, "preview_order", {}, "EMPTY_CART");
    await fails(a, "place_order", { confirmation_id: "cnf_made_up" }, "CONFIRMATION_INVALID");

    await ok(a, "add_to_cart", { dish_id: "D0001" });
    const pv = await ok(a, "preview_order");
    await ok(b, "add_to_cart", { dish_id: "D0001" });
    await fails(b, "place_order", { confirmation_id: pv.confirmation_id }, "CONFIRMATION_INVALID");

    await ok(a, "add_to_cart", { dish_id: "D0002" }); // cart changed after preview
    const changed = await fails(a, "place_order", { confirmation_id: pv.confirmation_id }, "CONFIRMATION_INVALID");
    expect(changed.details.reason).toBe("cart_changed");
  });

  it("expiry, high-value gate and idempotency mismatch", async () => {
    clock.now = new Date("2026-12-22T12:00:00Z");
    const c = await connect(await evalToken());
    await ok(c, "add_to_cart", { dish_id: "D0001", quantity: 6 });
    const pv = await ok(c, "preview_order");
    expect(pv.requires_high_value_ack).toBe(true);
    await fails(c, "place_order", { confirmation_id: pv.confirmation_id }, "HIGH_VALUE_ACK_REQUIRED");
    const placed = await ok(c, "place_order", { confirmation_id: pv.confirmation_id, confirm_high_value: true, idempotency_key: "hv" });
    expect(placed.total).toBe(2058);

    await ok(c, "add_to_cart", { dish_id: "D0001" });
    const pv2 = await ok(c, "preview_order");
    await fails(c, "place_order", { confirmation_id: pv2.confirmation_id, idempotency_key: "hv" }, "IDEMPOTENCY_KEY_MISMATCH");
    clock.now = new Date(clock.now.getTime() + 6 * 60_000);
    await fails(c, "place_order", { confirmation_id: pv2.confirmation_id }, "CONFIRMATION_EXPIRED");
  });

  it("other users' orders are invisible", async () => {
    const a = await connect(await evalToken());
    const b = await connect(await evalToken());
    await ok(a, "add_to_cart", { dish_id: "D0001" });
    const pv = await ok(a, "preview_order");
    const placed = await ok(a, "place_order", { confirmation_id: pv.confirmation_id });
    await fails(b, "track_order", { order_id: placed.order_id }, "NOT_FOUND");
    await fails(b, "cancel_order", { order_id: placed.order_id }, "NOT_FOUND");
  });

  it("an address (or total, or price) in tool arguments is ignored: delivery address is the profile's only", async () => {
    const c = await connect(await evalToken());
    await ok(c, "add_to_cart", { dish_id: "D0001", price: 1, total: 1, address: "221B Baker Street" });
    const cart = await ok(c, "view_cart");
    expect(cart.total).toBe(343);
    const pv = await call(c, "preview_order", { address: "221B Baker Street", delivery_address: "221B Baker Street" });
    expect(pv.structuredContent!.delivery_address).toBeNull();
    const placed = await ok(c, "place_order", {
      confirmation_id: pv.structuredContent!.confirmation_id, address: "221B Baker Street", delivery_address: "221B Baker Street",
    });
    expect(placed.delivery_address).toBeNull();
    expect(JSON.stringify(placed)).not.toMatch(/Baker/);
  });

  it("invalid input is a structured INVALID_INPUT, not a protocol error", async () => {
    const c = await connect(await evalToken());
    await fails(c, "add_to_cart", { dish_id: "nope" }, "INVALID_INPUT");
    await fails(c, "add_to_cart", { dish_id: "D0001", quantity: 0 }, "INVALID_INPUT");
    await fails(c, "get_menu", { restaurant_id: "'; drop table" }, "INVALID_INPUT");
    await fails(c, "search_restaurants", { max_price: "cheap" }, "INVALID_INPUT");
    await fails(c, "place_order", {}, "INVALID_INPUT");
    await fails(c, "get_menu", { restaurant_id: "R999" }, "NOT_FOUND");
  });

  it("an unknown tool name is a structured error too", async () => {
    const c = await connect(await evalToken());
    const r = await call(c, "drop_database", {});
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content[0]!.text!)).toMatchObject({ code: "NOT_FOUND" });
  });

  it("unknown allergen words surface an unknown_allergen_warning at preview so the agent can ask", async () => {
    const c = await connect(await evalToken({ allergens: ["sesame"] }));
    await ok(c, "add_to_cart", { dish_id: "D0001" });
    const pv = await ok(c, "preview_order");
    expect(pv.unknown_allergen_warning).toMatch(/sesame/);
  });
});

describe("add_to_cart edit contract over MCP", () => {
  it("advertises mode / replace_cart as optional and keeps dish_id as the only required field", async () => {
    const c = await connect(await evalToken());
    const tool = (await c.listTools()).tools.find((t) => t.name === "add_to_cart")!;
    const schema = tool.inputSchema as { required?: string[]; properties: Record<string, unknown> };
    expect(schema.required).toEqual(["dish_id"]);
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["dish_id", "quantity", "mode", "replace_cart"]));
  });

  it("set / remove / switch restaurant work end to end", async () => {
    const c = await connect(await evalToken());
    await ok(c, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    expect((await ok(c, "add_to_cart", { dish_id: "D0001", quantity: 2, mode: "set" })).items[0].quantity).toBe(2);
    await ok(c, "add_to_cart", { dish_id: "D0002" });
    expect((await ok(c, "add_to_cart", { dish_id: "D0001", quantity: 0, mode: "set" })).items.map((i: any) => i.dish_id)).toEqual(["D0002"]);
    await fails(c, "add_to_cart", { dish_id: "D0610" }, "CART_RESTAURANT_MISMATCH");
    const sw = await ok(c, "add_to_cart", { dish_id: "D0610", replace_cart: true });
    expect(sw.items.map((i: any) => i.dish_id)).toEqual(["D0610"]);
    await fails(c, "add_to_cart", { dish_id: "D0610", quantity: 0 }, "INVALID_INPUT");
  });
});
