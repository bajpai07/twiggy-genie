import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEvalUser } from "../services/auth";
import { addToCart, addToCartInput } from "../services/cart";
import { placeOrder, placeOrderInput, previewOrder } from "../services/orders";
import type { User } from "../services/context";
import { makeTestCtx } from "../../tests/helpers/test-ctx";
import { CHAT_CALL_TIMEOUT_MS, chat, CHAT_LIMIT_PER_USER_PER_HOUR, MAX_MESSAGE_CHARS, TURN_DEADLINE_MS } from "./chat-handler";
import { createLlmFromEnv } from "./llm/config";
import { openAiClient } from "./llm/openai";
import { scriptedLlm } from "./llm/fake";
import { LlmError } from "./llm/types";
import { withRetryAndFallback } from "./llm/retry";
import { DISHES, rest } from "./testing";

let t: Awaited<ReturnType<typeof makeTestCtx>>;
beforeAll(async () => { t = await makeTestCtx({ local: true }); }, 60_000);
afterAll(async () => { await t.close?.(); });

const post = (token: string | null, body: unknown, ip = "1.2.3.4") =>
  new Request("http://x/api/chat", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const events = async (res: Response) => (await res.text()).trim().split("\n").map((l) => JSON.parse(l));

describe("POST /api/chat", () => {
  it("requires a bearer token", async () => {
    const res = await chat(post(null, { message: "hi" }), t.ctx);
    expect(res.status).toBe(401);
  });

  it("names the missing env var when no LLM is configured (503)", async () => {
    const { token } = await createEvalUser(t.ctx, {});
    const saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (/^(LLM_|ANTHROPIC_|OPENAI_|OPENROUTER_|GROQ_|GEMINI_|GOOGLE_API)/.test(k)) delete process.env[k];
    process.env.LLM_PROVIDER = "google";
    try {
      const res = await chat(post(token, { message: "hi" }), t.ctx);
      expect(res.status).toBe(503);
      const b = await res.json();
      expect(b.error.code).toBe("LLM_NOT_CONFIGURED");
      expect(b.error.details.env).toBe("GEMINI_API_KEY");
    } finally { process.env = saved; }
  });

  it("streams events and ends with done + a session the client sends back", async () => {
    const { token } = await createEvalUser(t.ctx, { diet: "nonveg", city: "Bengaluru" });
    const d = DISHES.find((x) => x.restaurant_id === "R001")!;
    expect(rest("R001").is_open).toBe(true);
    const llm = scriptedLlm((_r, i) => (i === 0 ? { toolCalls: [{ name: "add_to_cart", arguments: { dish_id: d.id } }] } : "done"));
    const res = await chat(post(token, { message: `order ${d.name} from R001` }), t.ctx, { llm });
    expect(res.headers.get("content-type")).toContain("ndjson");
    const ev = await events(res);
    expect(ev.some((e) => e.type === "tool" && e.name === "add_to_cart")).toBe(true);
    const done = ev.at(-1);
    expect(done.type).toBe("done");
    expect(done.session.phase).toBe("awaiting_confirmation");
    // the next turn reuses the returned session; "yes" places the order with no model call
    const res2 = await chat(post(token, { message: "yes", session: done.session }), t.ctx, { llm: scriptedLlm(() => { throw new Error("no model here"); }) });
    const ev2 = await events(res2);
    expect(ev2.some((e) => e.type === "order")).toBe(true);
  });

  it("a turn that outlives its deadline ends with an error event telling the user to check their orders", async () => {
    const { token } = await createEvalUser(t.ctx, {});
    const hung = { model: "p", complete: () => new Promise<never>(() => undefined) };
    const ev = await events(await chat(post(token, { message: "order a paneer biryani" }), t.ctx, { llm: hung, deadlineMs: 50 }));
    expect(ev.at(-1)).toMatchObject({ type: "error", code: "TURN_TIMEOUT" });
    expect(ev.at(-1).message).toMatch(/check your orders/i);
    expect(ev.some((e) => e.type === "done")).toBe(false);
  });

  it("a hanging provider cannot eat the turn: each call is cut at the call limit, and the turn ends with an error event at its deadline, aborting in-flight calls", async () => {
    const { token } = await createEvalUser(t.ctx, {});
    let started = 0, aborted = 0;
    const hang = ((_u: string, init: RequestInit) => new Promise((_r, rej) => { started++; init.signal!.addEventListener("abort", () => { aborted++; rej(new DOMException("aborted", "AbortError")); }); })) as unknown as typeof fetch;
    const mk = (model: string) => openAiClient({ apiKey: "k", model, fetch: hang, timeoutMs: 60 });
    const llm = withRetryAndFallback(mk("primary"), mk("fallback"), { sleep: async () => undefined, maxRetries: 50 });
    const t0 = Date.now();
    const ev = await events(await chat(post(token, { message: "order a paneer biryani" }), t.ctx, { llm, deadlineMs: 500 }));
    const took = Date.now() - t0;
    expect(ev.at(-1)).toMatchObject({ type: "error", code: "TURN_TIMEOUT" });
    expect(took).toBeLessThan(500 + 400); // the deadline, not a retry loop
    expect(started).toBeGreaterThanOrEqual(4); // calls were cut at 60 ms and retried / sent to the fallback several times first
    await new Promise((r) => setTimeout(r, 250));
    const settled = started;
    await new Promise((r) => setTimeout(r, 250));
    expect(started).toBe(settled); // nothing new starts once the turn is over
    expect(aborted).toBe(started); // and nothing is left hanging
  });

  it("the chat path's per-call limit is far below the turn deadline; the eval driver keeps the 90 s default", async () => {
    expect(CHAT_CALL_TIMEOUT_MS).toBeLessThanOrEqual(20_000);
    expect(CHAT_CALL_TIMEOUT_MS * 2).toBeLessThan(TURN_DEADLINE_MS);
    const hang = ((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
    const { client } = createLlmFromEnv({ LLM_PROVIDER: "groq", GROQ_API_KEY: "k", LLM_MODEL: "m", LLM_FALLBACK_MODEL: "m" }, { fetch: hang, callTimeoutMs: 30, retry: { maxRetries: 0 } });
    const err = await client.complete({ system: "s", messages: [{ role: "user", content: "x" }], maxTokens: 5 }).catch((e) => e);
    expect(err).toMatchObject({ status: 408 });
  });

  it("a DAILY quota 429 is answered at once with the daily-limit message (same code), nothing changed, no waiting; per-minute 429 keeps the busy wording", async () => {
    const { token } = await createEvalUser(t.ctx, {});
    const daily = { model: "p", complete: async () => { throw new LlmError("LLM HTTP 429: Rate limit reached on requests per day (RPD): Limit 1000, Used 1000. Please try again in 14m.", 429); } };
    const waits: number[] = [];
    const ev = await events(await chat(post(token, { message: "order a paneer biryani" }), t.ctx, { llm: withRetryAndFallback(daily, null, { sleep: async (ms) => { waits.push(ms); } }) }));
    const last = ev.at(-1);
    expect(last).toMatchObject({ type: "error", code: "LLM_RATE_LIMITED" });
    expect(last.message).toMatch(/daily limit/);
    expect(last.message).toMatch(/Nothing was changed/);
    expect(last.message).toMatch(/try again later/);
    expect(waits).toEqual([]);
    const minute = { model: "p", complete: async () => { throw new LlmError("LLM HTTP 429: on tokens per minute (TPM): Limit 8000", 429); } };
    const ev2 = await events(await chat(post(token, { message: "order a paneer biryani" }), t.ctx, { llm: withRetryAndFallback(minute, null, { maxRetries: 1, sleep: async () => undefined }) }));
    expect(ev2.at(-1).message).toMatch(/very busy/);
  });
  it("a rate-limited model gives a friendly error event, not a crash; the fallback model is used first", async () => {
    const { token } = await createEvalUser(t.ctx, {});
    const limited = { model: "p", complete: async () => { throw new LlmError("LLM HTTP 429: secret-ish provider text", 429); } };
    const res = await chat(post(token, { message: "order a paneer biryani" }), t.ctx, { llm: withRetryAndFallback(limited, null, { maxRetries: 1, sleep: async () => undefined }) });
    expect(res.status).toBe(200);
    const ev = await events(res);
    expect(ev.at(-1)).toMatchObject({ type: "error", code: "LLM_RATE_LIMITED" });
    expect(JSON.stringify(ev)).not.toContain("secret-ish");
    const fb = withRetryAndFallback(limited, scriptedLlm(() => "hi from the fallback"), { sleep: async () => undefined });
    const ev2 = await events(await chat(post(token, { message: "order a paneer biryani" }), t.ctx, { llm: fb }));
    expect(ev2.some((e) => e.type === "reply" && /fallback/.test(e.text))).toBe(true);
  });

  it("'order my usual' uses the caller's OWN order history (server side), never another user's", async () => {
    const buy = async (u: User, dish: string) => {
      await addToCart(t.ctx, u, addToCartInput.parse({ dish_id: dish }));
      const p = await previewOrder(t.ctx, u);
      await placeOrder(t.ctx, u, placeOrderInput.parse({ confirmation_id: p.confirmation_id }));
    };
    const me = await createEvalUser(t.ctx, { diet: "nonveg", city: "Bengaluru" });
    const other = await createEvalUser(t.ctx, { diet: "nonveg", city: "Bengaluru" });
    await buy(me.user, "D0009");
    await buy(other.user, "D0010");
    await buy(other.user, "D0010");
    const noModel = scriptedLlm(() => { throw new Error("no model call expected"); });
    const ev = await events(await chat(post(me.token, { message: "order my usual" }), t.ctx, { llm: noModel }));
    const reply = ev.find((e) => e.type === "reply");
    expect(reply.kind).toBe("preview");
    expect(reply.text).toContain("Rava Upma (Regular)"); // D0009, mine
    expect(reply.text).not.toContain("Lemon Rice"); // D0010 is the other user's
  });

  it("rejects empty, oversized and malformed input", async () => {
    const { token } = await createEvalUser(t.ctx, {});
    expect((await chat(post(token, { message: "  " }), t.ctx)).status).toBe(400);
    expect((await chat(post(token, { message: "x".repeat(MAX_MESSAGE_CHARS + 1) }), t.ctx)).status).toBe(400);
    expect((await chat(post(token, { message: "hi", session: [1] }), t.ctx)).status).toBe(400);
  });

  it("rate limits per user and per IP", async () => {
    const { token } = await createEvalUser(t.ctx, {});
    const llm = scriptedLlm(() => "ok");
    let last = 200;
    for (let i = 0; i <= CHAT_LIMIT_PER_USER_PER_HOUR; i++) {
      const r = await chat(post(token, { message: "hello" }, `9.9.${i % 200}.1`), t.ctx, { llm });
      last = r.status; await r.text();
    }
    expect(last).toBe(429);
    const a = await createEvalUser(t.ctx, {});
    const b = await createEvalUser(t.ctx, {});
    expect((await chat(post(a.token, { message: "hi" }, "7.7.7.7"), t.ctx, { llm })).status).toBe(200);
    expect((await chat(post(b.token, { message: "hi" }, "7.7.7.7"), t.ctx, { llm })).status).toBe(200);
  }, 60_000);
});
