import { httpError, parseArgs } from "./anthropic";
import { readSse } from "./sse";
import { type ChatMessage, type CompleteOptions, type LlmClient, LlmError, type LlmRequest, type LlmResponse, type ToolCall } from "./types";

export function toOpenAiMessages(system: string, messages: ChatMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.content || null,
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) } : {}),
      });
    } else out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
  }
  return out;
}

/** OpenAI chat-completions wire format: OpenAI itself, OpenRouter, Groq, Gemini's compatibility endpoint, vLLM, Ollama... */
export function openAiClient(o: { apiKey: string; model: string; baseUrl?: string; fetch?: typeof fetch; maxTokensParam?: "max_tokens" | "max_completion_tokens" }): LlmClient {
  const doFetch = o.fetch ?? fetch;
  const base = (o.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  return {
    model: o.model,
    async complete(req: LlmRequest, opts: CompleteOptions = {}): Promise<LlmResponse> {
      const res = await doFetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${o.apiKey}` },
        signal: req.signal,
        body: JSON.stringify({
          model: o.model,
          [o.maxTokensParam ?? "max_tokens"]: req.maxTokens,
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          messages: toOpenAiMessages(req.system, req.messages),
          ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
          stream: true,
          stream_options: { include_usage: true },
        }),
      });
      if (!res.ok) throw await httpError(res);

      let text = "";
      let inputTokens = 0, outputTokens = 0, stopReason = "";
      const calls = new Map<number, { id: string; name: string; json: string }>();
      await readSse(res, (data) => {
        if (data === "[DONE]") return;
        let ev: any;
        try { ev = JSON.parse(data); } catch { return; }
        if (ev.error) throw new LlmError(`stream error: ${ev.error.message ?? data}`);
        if (ev.usage) { inputTokens = ev.usage.prompt_tokens ?? inputTokens; outputTokens = ev.usage.completion_tokens ?? outputTokens; }
        const choice = ev.choices?.[0];
        if (!choice) return;
        const delta = choice.delta ?? {};
        if (typeof delta.content === "string" && delta.content) { text += delta.content; opts.onText?.(delta.content); }
        for (const tc of delta.tool_calls ?? []) {
          const c = calls.get(tc.index ?? 0) ?? { id: "", name: "", json: "" };
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.name += tc.function.name;
          if (tc.function?.arguments) c.json += tc.function.arguments;
          calls.set(tc.index ?? 0, c);
        }
        if (choice.finish_reason) stopReason = choice.finish_reason;
      });
      const toolCalls: ToolCall[] = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, arguments: parseArgs(c.json) }));
      return { text, toolCalls, usage: { inputTokens, outputTokens }, model: o.model, stopReason };
    },
  };
}
