import { describe, expect, it } from "vitest";
import { anthropicClient, toAnthropicMessages } from "./anthropic";
import { createLlmFromEnv, resolveProvider } from "./config";
import { openAiClient, toOpenAiMessages } from "./openai";
import { estimateCostUsd } from "./pricing";
import { isDailyQuota, retryHintMs, withRetryAndFallback } from "./retry";
import { type LlmClient, LlmError, MissingLlmConfigError } from "./types";
import type { Wire } from "../wire";

const sse = (events: unknown[]) => new Response(events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
const req = { system: "sys", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 100 };

describe("anthropic adapter", () => {
  it("streams text, assembles a tool call from partial JSON and reports usage", async () => {
    let body: Wire;
    const c = anthropicClient({
      apiKey: "k", model: "m",
      fetch: (async (_u: string, init: RequestInit) => {
        body = JSON.parse(init.body as string);
        return sse([
          { type: "message_start", message: { usage: { input_tokens: 42 } } },
          { type: "content_block_start", index: 0, content_block: { type: "text" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
          { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu_1", name: "search_restaurants" } },
          { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"query":"bir' } },
          { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'yani"}' } },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 17 } },
          { type: "message_stop" },
        ]);
      }) as unknown as typeof fetch,
    });
    const deltas: string[] = [];
    const r = await c.complete({ ...req, tools: [{ name: "search_restaurants", description: "d", parameters: { type: "object", properties: {} } }] }, { onText: (d) => deltas.push(d) });
    expect(deltas).toEqual(["Hel", "lo"]);
    expect(r).toMatchObject({ text: "Hello", usage: { inputTokens: 42, outputTokens: 17 }, stopReason: "tool_use", toolCalls: [{ id: "tu_1", name: "search_restaurants", arguments: { query: "biryani" } }] });
    expect(body.tools[0].input_schema).toBeDefined();
    expect(body.stream).toBe(true);
  });
  it("sends the key only in the x-api-key header", async () => {
    let headers: Record<string, string> = {}; let url = "";
    const c = anthropicClient({ apiKey: "sekret", model: "m", fetch: (async (u: string, init: RequestInit) => { url = u; headers = init.headers as Record<string, string>; return sse([{ type: "message_stop" }]); }) as unknown as typeof fetch });
    await c.complete(req);
    expect(headers["x-api-key"]).toBe("sekret");
    expect(url).not.toContain("sekret");
  });
  it("converts history: tool calls become tool_use, consecutive tool results merge into one user turn", () => {
    const m = toAnthropicMessages([
      { role: "user", content: "hi" },
      { role: "assistant", content: "ok", toolCalls: [{ id: "a", name: "t", arguments: { x: 1 } }, { id: "b", name: "t", arguments: {} }] },
      { role: "tool", toolCallId: "a", name: "t", content: "r1" },
      { role: "tool", toolCallId: "b", name: "t", content: "r2", isError: true },
    ]);
    expect(m).toHaveLength(3);
    expect(m[1]!.content).toEqual([{ type: "text", text: "ok" }, { type: "tool_use", id: "a", name: "t", input: { x: 1 } }, { type: "tool_use", id: "b", name: "t", input: {} }]);
    expect(m[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "r1" }, { type: "tool_result", tool_use_id: "b", content: "r2", is_error: true }] });
  });
});

describe("openai-compatible adapter", () => {
  it("streams text and tool-call fragments, reads usage from the last chunk", async () => {
    const c = openAiClient({
      apiKey: "k", model: "m", baseUrl: "https://x.test/v1",
      fetch: (async () => sse([
        { choices: [{ delta: { content: "Hi " } }] },
        { choices: [{ delta: { content: "there" } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "add_to_cart", arguments: '{"dish_id":"D0' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '001","quantity":2}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 50, completion_tokens: 9 } },
        "[DONE]",
      ])) as unknown as typeof fetch,
    });
    const r = await c.complete(req);
    expect(r).toMatchObject({ text: "Hi there", usage: { inputTokens: 50, outputTokens: 9 }, stopReason: "tool_calls", toolCalls: [{ id: "c1", name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 2 } }] });
  });
  it("uses max_completion_tokens when asked and puts the system prompt first", async () => {
    let body: Wire;
    const c = openAiClient({ apiKey: "k", model: "m", maxTokensParam: "max_completion_tokens", fetch: (async (_u: string, init: RequestInit) => { body = JSON.parse(init.body as string); return sse(["[DONE]"]); }) as unknown as typeof fetch });
    await c.complete(req);
    expect(body.max_completion_tokens).toBe(100);
    expect(body.messages[0]).toEqual({ role: "system", content: "sys" });
  });
  it("converts tool history", () => {
    const m = toOpenAiMessages("S", [{ role: "assistant", content: "", toolCalls: [{ id: "a", name: "t", arguments: { q: 1 } }] }, { role: "tool", toolCallId: "a", name: "t", content: "r" }]);
    expect(m[1]).toMatchObject({ role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "t", arguments: '{"q":1}' } }] });
    expect(m[2]).toEqual({ role: "tool", tool_call_id: "a", content: "r" });
  });
});

describe("retry and fallback", () => {
  const ok = (model: string): LlmClient => ({ model, complete: async () => ({ text: model, toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, model, stopReason: "end_turn" }) });
  const failing = (model: string, errs: unknown[]): LlmClient & { n: number } => {
    const c = { model, n: 0, complete: async () => { const e = errs[Math.min(c.n++, errs.length - 1)]; if (e === "ok") return (await ok(model).complete({} as never)); throw e; } };
    return c as never;
  };
  const noSleep = { sleep: async () => undefined };

  it("retries 429 with Retry-After and then succeeds", async () => {
    const waits: number[] = [];
    const p = failing("p", [new LlmError("rate", 429, 2000), new LlmError("rate", 429), "ok"]);
    const c = withRetryAndFallback(p, null, { sleep: async (ms) => { waits.push(ms); }, baseDelayMs: 500 });
    expect((await c.complete(req)).text).toBe("p");
    expect(p.n).toBe(3);
    expect(waits).toEqual([2000, 1000]);
  });
  it("tries the fallback model FIRST when the primary is rate limited, without sleeping", async () => {
    const p = failing("p", [new LlmError("rate", 429)]);
    const waits: number[] = [];
    const c = withRetryAndFallback(p, ok("f"), { sleep: async (ms) => { waits.push(ms); } });
    expect((await c.complete(req)).text).toBe("f");
    expect(p.n).toBe(1);
    expect(waits).toEqual([]);
  });
  it("when both models are limited it waits for the provider's hint and goes again", async () => {
    const p = failing("p", [new LlmError("LLM HTTP 429: Please try again in 712.5ms", 429), "ok"]);
    const f = failing("f", [new LlmError("rate", 429, 3000), "ok"]);
    const waits: number[] = [];
    const c = withRetryAndFallback(p, f, { sleep: async (ms) => { waits.push(ms); } });
    expect((await c.complete(req)).text).toBe("p");
    expect(waits).toEqual([713]);
  });
  it("retries malformed tool-call JSON, with a little more temperature each time", async () => {
    const seen: (number | undefined)[] = [];
    let n = 0;
    const p: LlmClient = { model: "p", complete: async (r) => { seen.push(r.temperature); if (n++ < 2) throw new LlmError("stream error: Failed to parse tool call arguments as JSON"); return { text: "ok", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, model: "p", stopReason: "end_turn" }; } };
    expect((await withRetryAndFallback(p, null, noSleep).complete({ ...req, temperature: 0.2 })).text).toBe("ok");
    expect(seen[2]!).toBeGreaterThan(seen[0]!);
  });
  it("parses provider hints", () => {
    expect(retryHintMs("Please try again in 712.5ms.")).toBe(713);
    expect(retryHintMs("try again in 1m3.2s")).toBe(63_200);
    expect(retryHintMs("try again in 5s")).toBe(5000);
    expect(retryHintMs("nothing here")).toBeUndefined();
  });
  it("does not retry client errors (400/401) and does not fall back for them", async () => {
    const p = failing("p", [new LlmError("bad key", 401)]);
    const f = failing("f", ["ok"]);
    await expect(withRetryAndFallback(p, f, noSleep).complete(req)).rejects.toMatchObject({ status: 401 });
    expect(p.n).toBe(1);
    expect(f.n).toBe(0);
  });
  it("does not retry after text was already streamed to the user", async () => {
    let n = 0;
    const p: LlmClient = { model: "p", complete: async (_r, o) => { n++; o?.onText?.("partial"); throw new LlmError("boom", 503); } };
    await expect(withRetryAndFallback(p, null, noSleep).complete(req, { onText: () => undefined })).rejects.toBeInstanceOf(LlmError);
    expect(n).toBe(1);
  });
  it("retries network failures (TypeError from fetch)", async () => {
    const p = failing("p", [new TypeError("fetch failed"), "ok"]);
    expect((await withRetryAndFallback(p, null, noSleep).complete(req)).text).toBe("p");
  });
});

describe("a 429 that is a DAILY quota stop is not retried (no real API calls: synthetic error shapes)", () => {
  const ok = (model: string): LlmClient => ({ model, complete: async () => ({ text: model, toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, model, stopReason: "end_turn" }) });
  const failing = (model: string, errs: unknown[]): LlmClient & { n: number } => {
    const c = { model, n: 0, complete: async () => { const e = errs[Math.min(c.n++, errs.length - 1)]; if (e === "ok") return ok(model).complete({} as never); throw e; } };
    return c as never;
  };
  /** what the provider's HTTP 429 body looks like, run through the real error builder (the message keeps only 300 characters of it) */
  const httpFail = async (body: string): Promise<LlmError> => {
    const c = openAiClient({ apiKey: "k", model: "m", baseUrl: "https://x.test/v1", fetch: (async () => new Response(body, { status: 429 })) as never });
    return c.complete({ system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 10 }).then(() => { throw new Error("should have failed"); }, (e) => e as LlmError);
  };
  const pad = "x".repeat(400); // the quota id comes after the first 300 characters, as in a real Gemini error
  const geminiDaily = JSON.stringify({ error: { code: 429, message: "You exceeded your current quota, please check your plan and billing details. " + pad, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } });
  const geminiMinute = JSON.stringify({ error: { code: 429, message: "You exceeded your current quota. " + pad, status: "RESOURCE_EXHAUSTED", details: [{ violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] }] } });
  const groqDaily = "LLM HTTP 429: Rate limit reached for model `openai/gpt-oss-120b` in organization `org_x` service tier `on_demand` on requests per day (RPD): Limit 1000, Used 1000, Requested 1. Please try again in 14m23.5s.";
  const groqMinute = "LLM HTTP 429: Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 7900, Requested 500. Please try again in 3.2s.";

  it("detects the daily stop from the Gemini quota id (even past the 300 characters kept in the message) and from the Groq message", async () => {
    const g = await httpFail(geminiDaily);
    expect(g.message.includes("PerDay")).toBe(false); // the id is NOT in the kept message, so the flag from the whole body is what finds it
    expect(g.dailyQuota).toBe(true);
    expect(isDailyQuota(g)).toBe(true);
    expect(isDailyQuota(new LlmError(groqDaily, 429))).toBe(true);
    expect(isDailyQuota(new LlmError("LLM HTTP 429: Rate limit reached on tokens per day (TPD): Limit 200000, Used 199999", 429))).toBe(true);
  });
  it("per-minute limits, unclear messages, other statuses and other errors are NOT daily stops", async () => {
    expect(isDailyQuota(await httpFail(geminiMinute))).toBe(false);
    expect(isDailyQuota(new LlmError(groqMinute, 429))).toBe(false);
    expect(isDailyQuota(new LlmError("rate", 429))).toBe(false);
    expect(isDailyQuota(new LlmError("LLM HTTP 429: Too many requests", 429))).toBe(false);
    expect(isDailyQuota(new LlmError("per day (RPD) but also tokens per minute (TPM)", 429))).toBe(false); // unsure -> keep the normal behaviour
    expect(isDailyQuota(new LlmError("requests per day", 500))).toBe(false);
    expect(isDailyQuota(new Error("requests per day"))).toBe(false);
  });
  it.each([["gemini", async () => httpFail(geminiDaily)], ["groq", async () => new LlmError(groqDaily, 429)]])("%s daily 429: one attempt, no sleeping, the error comes straight out", async (_n, make) => {
    const err = await make();
    const p = failing("p", [err]);
    const waits: number[] = [];
    await expect(withRetryAndFallback(p, null, { sleep: async (ms) => { waits.push(ms); } }).complete(req)).rejects.toBe(err);
    expect(p.n).toBe(1);
    expect(waits).toEqual([]);
  });
  it("a per-minute 429 still retries exactly as before (hint honoured, then success)", async () => {
    const p = failing("p", [await httpFail(geminiMinute), new LlmError(groqMinute, 429), "ok"]);
    const waits: number[] = [];
    const c = withRetryAndFallback(p, null, { sleep: async (ms) => { waits.push(ms); }, baseDelayMs: 500 });
    expect((await c.complete(req)).text).toBe("p");
    expect(p.n).toBe(3);
    expect(waits.length).toBe(2);
  });
  it("with a fallback: the fallback is still tried first; when BOTH are at their daily limit it stops at once", async () => {
    const dailyP = failing("p", [new LlmError(groqDaily, 429)]);
    const w1: number[] = [];
    expect((await withRetryAndFallback(dailyP, ok("f"), { sleep: async (ms) => { w1.push(ms); } }).complete(req)).text).toBe("f");
    expect(w1).toEqual([]);
    const p = failing("p", [new LlmError(groqDaily, 429)]);
    const f = failing("f", [new LlmError(groqDaily, 429)]);
    const w2: number[] = [];
    await expect(withRetryAndFallback(p, f, { sleep: async (ms) => { w2.push(ms); } }).complete(req)).rejects.toBeInstanceOf(LlmError);
    expect([p.n, f.n, w2]).toEqual([1, 1, []]);
    // one daily, one per-minute: the per-minute model may free up, so the old behaviour (wait, go again) stays
    const p2 = failing("p", [new LlmError(groqDaily, 429), "ok"]);
    const f2 = failing("f", [new LlmError(groqMinute, 429, 1500)]);
    const w3: number[] = [];
    expect((await withRetryAndFallback(p2, f2, { sleep: async (ms) => { w3.push(ms); } }).complete(req)).text).toBe("p");
    expect(w3).toEqual([1500]);
  });
});

describe("the mock provider (browser smoke test only)", () => {
  it("needs the explicit switch and never runs on Vercel", () => {
    expect(() => createLlmFromEnv({ LLM_PROVIDER: "mock" })).toThrowError(/smoke test/);
    expect(() => createLlmFromEnv({ LLM_PROVIDER: "mock", E2E_MOCK_LLM: "1", VERCEL: "1" })).toThrowError(/smoke test/);
    expect(createLlmFromEnv({ LLM_PROVIDER: "mock", E2E_MOCK_LLM: "1" }).info.provider).toBe("mock");
  });
});

describe("config from env (keys never come from code)", () => {
  it("names the missing env var", () => {
    expect(() => createLlmFromEnv({})).toThrowError(/LLM_PROVIDER/);
    expect(() => createLlmFromEnv({ LLM_PROVIDER: "anthropic" })).toThrowError(/ANTHROPIC_API_KEY/);
    expect(() => createLlmFromEnv({ LLM_PROVIDER: "openai", LLM_MODEL: "m" })).toThrowError(/OPENAI_API_KEY/);
    expect(() => createLlmFromEnv({ LLM_PROVIDER: "openai", OPENAI_API_KEY: "k" })).toThrowError(/LLM_MODEL/);
    expect(() => createLlmFromEnv({ LLM_PROVIDER: "gemini", LLM_MODEL: "m" })).toThrowError(/GEMINI_API_KEY/);
    expect(() => createLlmFromEnv({ LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "k", LLM_MODEL: "m" })).toThrowError(/LLM_BASE_URL/);
    expect(() => createLlmFromEnv({ LLM_PROVIDER: "nope" })).toThrowError(MissingLlmConfigError);
    try { createLlmFromEnv({ LLM_PROVIDER: "anthropic" }); } catch (e) { expect((e as MissingLlmConfigError).envVar).toBe("ANTHROPIC_API_KEY"); }
  });
  it("Gemini defaults point at currently served models, never the retired 2.5 ones", () => {
    for (const provider of ["google", "gemini"]) {
      const { info } = createLlmFromEnv({ LLM_PROVIDER: provider, GEMINI_API_KEY: "k" });
      expect(info).toMatchObject({ provider: "gemini", model: "gemini-3.5-flash", fallbackModel: "gemini-3.5-flash-lite" });
      expect(JSON.stringify(info)).not.toMatch(/gemini-2\.5/);
    }
    expect(createLlmFromEnv({ LLM_PROVIDER: "google", GOOGLE_API_KEY: "k", LLM_MODEL: "x" }).info.model).toBe("x"); // an explicit choice still wins
  });
  it("Gemini asks for minimal reasoning by default; LLM_REASONING_EFFORT overrides it; other providers send nothing", async () => {
    const bodies: Record<string, Wire>[] = [];
    const fetchFn = (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }]); }) as unknown as typeof fetch;
    const ask = (env: Record<string, string>) => createLlmFromEnv(env, { fetch: fetchFn }).client.complete({ system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 5 });
    await ask({ LLM_PROVIDER: "google", GEMINI_API_KEY: "k" });
    await ask({ LLM_PROVIDER: "google", GEMINI_API_KEY: "k", LLM_REASONING_EFFORT: "low" });
    await ask({ LLM_PROVIDER: "google", GEMINI_API_KEY: "k", LLM_REASONING_EFFORT: "default" });
    await ask({ LLM_PROVIDER: "groq", GROQ_API_KEY: "k", LLM_MODEL: "m" });
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(["minimal", "low", undefined, undefined]);
  });

  it("hidden reasoning tokens count: output tokens = total - prompt when the provider leaves them out of completion_tokens", async () => {
    const fetchFn = (async () => sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 38, completion_tokens: 12, total_tokens: 434 } }])) as unknown as typeof fetch;
    const r = await openAiClient({ apiKey: "k", model: "m", fetch: fetchFn }).complete({ system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 5 });
    expect(r.usage).toEqual({ inputTokens: 38, outputTokens: 396 });
  });

  it("Gemini 3 thought signatures come back with the tool call that carried them (otherwise the next request is a 400)", async () => {
    const sig = { google: { thought_signature: "SIG123" } };
    const first = (async () => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", extra_content: sig, function: { name: "view_cart", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }])) as unknown as typeof fetch;
    const c1 = await openAiClient({ apiKey: "k", model: "m", fetch: first }).complete({ system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 5 });
    expect(c1.toolCalls[0]).toMatchObject({ name: "view_cart", providerData: sig });
    const sent = toOpenAiMessages("s", [{ role: "user", content: "hi" }, { role: "assistant", content: "", toolCalls: c1.toolCalls }, { role: "tool", toolCallId: "c1", name: "view_cart", content: "{}" }]) as Wire[];
    expect(sent[2].tool_calls[0].extra_content).toEqual(sig);
    expect(JSON.stringify(toOpenAiMessages("s", [{ role: "assistant", content: "x", toolCalls: [{ id: "a", name: "n", arguments: {} }] }]))).not.toContain("extra_content");
  });

  it("infers the provider from the key that is present, anthropic first", () => {
    expect(resolveProvider({ OPENAI_API_KEY: "k" })).toBe("openai");
    expect(resolveProvider({ ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k" })).toBe("anthropic");
    expect(resolveProvider({ GROQ_API_KEY: "k" })).toBe("groq");
  });
  it("builds a client with primary and fallback models", () => {
    const { info } = createLlmFromEnv({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", LLM_MODEL: "big", LLM_FALLBACK_MODEL: "small" });
    expect(info).toEqual({ provider: "anthropic", model: "big", fallbackModel: "small" });
    expect(createLlmFromEnv({ LLM_PROVIDER: "openai", OPENAI_API_KEY: "k", LLM_MODEL: "x" }).info.fallbackModel).toBeNull();
  });
});

describe("cost estimate", () => {
  it("prices known models, honours overrides, returns null when unknown", () => {
    expect(estimateCostUsd("claude-sonnet-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000 }, {})).toBeCloseTo(18);
    expect(estimateCostUsd("anything", { inputTokens: 1_000_000, outputTokens: 0 }, { LLM_PRICE_IN_PER_M: "2", LLM_PRICE_OUT_PER_M: "4" })).toBeCloseTo(2);
    expect(estimateCostUsd("mystery-model", { inputTokens: 5, outputTokens: 5 }, {})).toBeNull();
  });
});
