import { describe, expect, it } from "vitest";
import { openAiClient } from "./openai";
import { firstBalancedObject, repairJsonObject, repairToolCalls } from "./repair";
import { isMalformedToolJson, withRetryAndFallback } from "./retry";
import { type LlmClient, LlmError } from "./types";

const TOOLS = ["search_restaurants", "add_to_cart"];
const sse = (events: unknown[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
const req = { system: "s", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 100, tools: TOOLS.map((name) => ({ name, description: name, parameters: { type: "object" as const, properties: {} } })) };

describe("tool-call JSON repair", () => {
  it("takes the first balanced object and ignores trailing text, braces inside strings, trailing commas", () => {
    expect(firstBalancedObject('x {"a":{"b":1}} trailing {"c":2}')).toBe('{"a":{"b":1}}');
    expect(firstBalancedObject('{"q":"a } b"} tail')).toBe('{"q":"a } b"}');
    expect(repairJsonObject('{"city":"Delhi",} </function>')).toEqual({ city: "Delhi" });
    expect(repairJsonObject("no object here")).toBeUndefined();
    expect(repairJsonObject('{"a":')).toBeUndefined();
  });
  it("recovers a call from the provider's failed_generation, only for a known tool with parseable arguments", () => {
    expect(repairToolCalls('<function=search_restaurants>{"city":"Delhi","limit":5}</function>', TOOLS)).toMatchObject([{ name: "search_restaurants", arguments: { city: "Delhi", limit: 5 } }]);
    expect(repairToolCalls('<function=search_restaurants{"city":"Pune",}</function>', TOOLS)[0]?.arguments).toEqual({ city: "Pune" });
    expect(repairToolCalls('{"name":"add_to_cart","arguments":{"dish_id":"D1"}} oops', TOOLS)[0]).toMatchObject({ name: "add_to_cart", arguments: { dish_id: "D1" } });
    expect(repairToolCalls('{"name":"add_to_cart","arguments":"{\\"dish_id\\":\\"D2\\"}"}', TOOLS)[0]?.arguments).toEqual({ dish_id: "D2" });
    expect(repairToolCalls('<function=drop_database>{"x":1}</function>', TOOLS)).toEqual([]); // unknown tool
    expect(repairToolCalls('<function=search_restaurants>{"city":', TOOLS)).toEqual([]); // unparseable
    expect(repairToolCalls("just words", TOOLS)).toEqual([]);
  });
  it("the OpenAI-compatible client turns a provider tool_use_failed error with failed_generation into the tool call", async () => {
    const fetchFn = (async () => sse([{ error: { message: "Failed to parse tool call arguments as JSON", code: "tool_use_failed", failed_generation: '<function=search_restaurants>{"city":"Delhi"}</function>' } }])) as unknown as typeof fetch;
    const r = await openAiClient({ apiKey: "k", model: "m", fetch: fetchFn }).complete(req);
    expect(r.toolCalls).toMatchObject([{ name: "search_restaurants", arguments: { city: "Delhi" } }]);
  });
  it("an HTTP 400 carrying failed_generation is repaired too; an unrepairable one still throws a retryable malformed error", async () => {
    const http = (fg: string) => (async () => new Response(JSON.stringify({ error: { message: "Failed to parse tool call arguments as JSON", failed_generation: fg } }), { status: 400 })) as unknown as typeof fetch;
    expect((await openAiClient({ apiKey: "k", model: "m", fetch: http('<function=add_to_cart>{"dish_id":"D9"}') }).complete(req)).toolCalls[0]?.arguments).toEqual({ dish_id: "D9" });
    await expect(openAiClient({ apiKey: "k", model: "m", fetch: http("garbage") }).complete(req)).rejects.toSatisfy(isMalformedToolJson);
  });
  it("retries malformed tool JSON at most three times (no long sleeping), then throws it for the agent to handle", async () => {
    let n = 0;
    const bad: LlmClient = { model: "p", complete: async () => { n++; throw new LlmError("stream error: Failed to parse tool call arguments as JSON"); } };
    await expect(withRetryAndFallback(bad, null, { sleep: async () => undefined }).complete(req)).rejects.toSatisfy(isMalformedToolJson);
    expect(n).toBe(3);
  });
  it("a provider call that hangs is cut after the time limit and becomes a retryable 408", async () => {
    const hang = ((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
    const err = await openAiClient({ apiKey: "k", model: "m", fetch: hang, timeoutMs: 30 }).complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err.status).toBe(408);
  });
});
