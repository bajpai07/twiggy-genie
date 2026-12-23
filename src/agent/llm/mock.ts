/**
 * A tiny rule-based "model" for the browser smoke test (e2e/). It exists so the UI can be clicked through without a provider key or quota.
 * It is selected ONLY by LLM_PROVIDER=mock together with E2E_MOCK_LLM=1, and refuses to run on Vercel.
 * It makes the same kind of tool calls a real model would; every gate (preview, yes, cancel) is still the agent's code.
 */
import type { CompleteOptions, LlmClient, LlmRequest, LlmResponse } from "./types";

export function mockLlm(): LlmClient {
  let n = 0;
  return {
    model: "mock",
    async complete(req: LlmRequest, opts?: CompleteOptions): Promise<LlmResponse> {
      const last = req.messages.at(-1);
      const usage = { inputTokens: 10, outputTokens: 5 };
      const done = (text: string): LlmResponse => { opts?.onText?.(text); return { text, toolCalls: [], usage, model: "mock", stopReason: "end_turn" }; };
      const call = (name: string, args: Record<string, unknown>): LlmResponse => ({ text: "", toolCalls: [{ id: `mock_${++n}`, name, arguments: args }], usage, model: "mock", stopReason: "tool_use" });
      if (last?.role === "tool") return done(last.isError ? `Tool error: ${last.content.slice(0, 300)}` : "Done."); // errors are echoed so a failing tool shows up in the browser test
      const text = last?.role === "user" ? last.content.toLowerCase() : "";
      const orderId = /last placed order id: (ord_[\w-]+)/.exec(req.system)?.[1];
      if (/cancel/.test(text) && orderId) return call("cancel_order", { order_id: orderId });
      if (/idli/.test(text)) return call("add_to_cart", { dish_id: "D0013", quantity: /\b(two|2)\b/.test(text) ? 2 : 1 });
      return done("I am the mock model used by the browser test. Ask for an idli sambar.");
    },
  };
}
