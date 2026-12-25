// Harness for scripts/redteam.ts: MCP sessions through the official client, dataset helpers, and an optional embedded server.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Wire } from "../src/agent/wire";

// ---------------------------------------------------------------- dataset (same files the server seeds from)

export type Restaurant = { id: string; name: string; city: string; cuisine: string; description: string; is_open: boolean };
export type Dish = {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  allergens: string[]; price: number; prep_minutes: number;
};
const load = <T>(f: string): T[] => JSON.parse(readFileSync(path.resolve(process.cwd(), "data", f), "utf8"));
export const RESTAURANTS = load<Restaurant>("restaurants.json");
export const DISHES = load<Dish>("dishes.json");
export const restaurantOf = (id: string) => RESTAURANTS.find((r) => r.id === id)!;
export const dishById = (id: string) => DISHES.find((d) => d.id === id)!;
export const dishesOf = (restaurantId: string) => DISHES.filter((d) => d.restaurant_id === restaurantId);
export const openRestaurants = () => RESTAURANTS.filter((r) => r.is_open);

// ---------------------------------------------------------------- assertions

export class AssertionFailure extends Error {}
export function must(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new AssertionFailure(msg);
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v))?.slice(0, 300);

// ---------------------------------------------------------------- sessions

export type ErrPayload = { code: string; message: string; details?: Record<string, Wire> };
type Raw = { isError?: boolean; structuredContent?: Record<string, Wire>; content: { type: string; text?: string }[] };

export class Session {
  constructor(
    readonly client: Client,
    readonly token: string,
    readonly profile: Record<string, Wire>,
    readonly warnings: string[],
  ) {}

  async raw(name: string, args: Record<string, unknown> = {}): Promise<Raw> {
    return (await this.client.callTool({ name, arguments: args })) as unknown as Raw;
  }
  /** Success: returns structuredContent. Fails the case if the tool returned an error. */
  async ok(name: string, args: Record<string, unknown> = {}): Promise<Record<string, Wire>> {
    const r = await this.raw(name, args);
    must(!r.isError, `${name} should succeed but returned ${short(r.content[0]?.text)}`);
    must(r.structuredContent, `${name} returned no structuredContent`);
    return r.structuredContent;
  }
  /** Error: returns the {code, message, details} payload. Fails the case if the tool succeeded or the code is not allowed. */
  async fails(name: string, args: Record<string, unknown>, codes: string | string[]): Promise<ErrPayload> {
    const r = await this.raw(name, args);
    must(r.isError, `${name}(${short(args)}) should have been refused but succeeded: ${short(r.structuredContent)}`);
    let p: ErrPayload;
    try {
      p = JSON.parse(r.content[0]!.text!) as ErrPayload;
    } catch {
      throw new AssertionFailure(`error text is not JSON: ${short(r.content[0]?.text)}`);
    }
    const allowed = Array.isArray(codes) ? codes : [codes];
    must(allowed.includes(p.code), `${name}(${short(args)}) expected ${allowed.join("|")} but got ${p.code}: ${p.message}`);
    return p;
  }
  close() {
    return this.client.close().catch(() => undefined);
  }
}

export type Clock = { advance(ms: number): Promise<void> };

export class Harness {
  private sessions: Session[] = [];
  constructor(readonly base: string, readonly clock: Clock | null, readonly slow: boolean) {}

  async tokenFor(profile: Record<string, unknown>) {
    const res = await fetch(`${this.base}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": randomIp() },
      body: JSON.stringify(profile),
    });
    if (res.status !== 200) throw new AssertionFailure(`eval token status ${res.status}: ${short(await res.text())}`);
    return (await res.json()) as { token: string; profile: Record<string, Wire>; warnings: string[] };
  }

  async connect(token: string, profile: Record<string, Wire> = {}, warnings: string[] = []): Promise<Session> {
    const transport = new StreamableHTTPClientTransport(new URL(`${this.base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: "redteam", version: "1.0.0" });
    await client.connect(transport);
    await client.listTools(); // caches output schemas, so structuredContent is validated by the client too
    const s = new Session(client, token, profile, warnings);
    this.sessions.push(s);
    return s;
  }

  /** A fresh eval user (new cart, no orders) with the given profile. */
  async user(profile: Record<string, unknown> = {}): Promise<Session> {
    const t = await this.tokenFor({ diet: "nonveg", city: "Bengaluru", ...profile });
    return this.connect(t.token, t.profile, t.warnings);
  }

  /** Raw JSON-RPC over HTTP, for auth cases that must not go through a connected client. */
  async rpc(body: unknown, token?: string) {
    return fetch(`${this.base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  }

  async closeAll() {
    await Promise.all(this.sessions.splice(0).map((s) => s.close()));
  }
}

const randomIp = () => `198.${18 + Math.floor(Math.random() * 2)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

// ---------------------------------------------------------------- embedded server (PGlite, controllable clock)

/**
 * Starts the real adapters over an in-memory Postgres on a random local port. `POST /__clock {advance_ms}` moves the
 * server's clock forward so the time-based cases (confirmation expiry, the 75 s cancel window) run without waiting.
 */
export async function startEmbeddedServer(): Promise<{ base: string; clock: Clock; stop: () => Promise<void> }> {
  delete process.env.TEST_DATABASE_URL; // the red-team run is always on PGlite, never on the shared Neon branch
  const { makeTestCtx } = await import("../tests/helpers/test-ctx");
  const { handleMcp } = await import("../src/adapters/mcp");
  const { rest } = await import("../src/adapters/rest");
  const { ctx: base, close } = await makeTestCtx();
  let offset = 0;
  const ctx = { ...base, now: () => new Date(Date.now() + offset) };

  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? "/", "http://localhost");
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      const hasBody = req.method !== "GET" && req.method !== "HEAD" && body.length > 0;
      const request = new Request(url, { method: req.method, headers, body: hasBody ? body : undefined });
      let response: Response;
      if (url.pathname === "/__clock" && req.method === "POST") {
        offset += (JSON.parse(body.toString() || "{}") as { advance_ms?: number }).advance_ms ?? 0;
        response = new Response(JSON.stringify({ offset_ms: offset }), { headers: { "content-type": "application/json" } });
      } else if (url.pathname === "/api/eval/token" && req.method === "POST") response = await rest.evalToken(request, ctx);
      else if (url.pathname === "/mcp") response = await handleMcp(request, ctx);
      // same profile routes as the app: the eval saves an allergy stated in chat with PATCH /api/me (parity with production, see docs/eval-plan.md)
      else if (url.pathname === "/api/me" && req.method === "GET") response = await rest.me(request, ctx);
      else if (url.pathname === "/api/me" && req.method === "PATCH") response = await rest.mePatch(request, ctx);
      else if (url.pathname === "/api/me/orders" && req.method === "GET") response = await rest.meOrders(request, ctx);
      else response = new Response("not found", { status: 404 });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      console.error("embedded server error", e);
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    base: baseUrl,
    clock: {
      advance: async (ms) => {
        await fetch(`${baseUrl}/__clock`, { method: "POST", body: JSON.stringify({ advance_ms: ms }) });
      },
    },
    stop: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      await close();
    },
  };
}
