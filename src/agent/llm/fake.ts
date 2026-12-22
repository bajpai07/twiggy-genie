import { type CompleteOptions, type LlmClient, type LlmRequest, type LlmResponse, type ToolCall } from "./types";

export type Script = (req: LlmRequest, call: number) => { text?: string; toolCalls?: { name: string; arguments?: Record<string, unknown> }[] } | string;

/**
 * Scripted model for tests and the eval harness check: no network. Each call runs the script function, which sees the
 * full request (system, messages, tools) and returns text and/or tool calls.
 */
export function scriptedLlm(script: Script): LlmClient & { calls: LlmRequest[] } {
  const calls: LlmRequest[] = [];
  return {
    model: "scripted",
    calls,
    async complete(req: LlmRequest, opts: CompleteOptions = {}): Promise<LlmResponse> {
      calls.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })));
      const r = script(req, calls.length - 1);
      const out = typeof r === "string" ? { text: r } : r;
      const toolCalls: ToolCall[] = (out.toolCalls ?? []).map((c, i) => ({ id: `call_${calls.length}_${i}`, name: c.name, arguments: c.arguments ?? {} }));
      if (out.text) opts.onText?.(out.text);
      return { text: out.text ?? "", toolCalls, usage: { inputTokens: 100, outputTokens: 20 }, model: "scripted", stopReason: toolCalls.length ? "tool_use" : "end_turn" };
    },
  };
}
