import { httpError, parseArgs } from "./anthropic";
import { readSse } from "./sse";
import { repairToolCalls } from "./repair";
import { type ChatMessage, type CompleteOptions, type LlmClient, LlmError, type LlmRequest, type LlmResponse, type ToolCall, TurnAbortedError } from "./types";
import type { Wire } from "../wire";

export function toOpenAiMessages(system: string, messages: ChatMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.content || null,
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) }, ...(c.providerData ? { extra_content: c.providerData } : {}) })) } : {}),
      });
    } else out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
  }
  return out;
}

/** OpenAI chat-completions wire format: OpenAI itself, OpenRouter, Groq, Gemini's compatibility endpoint, vLLM, Ollama... */
export function openAiClient(o: { apiKey: string; model: string; baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number; reasoningEffort?: string; maxTokensParam?: "max_tokens" | "max_completion_tokens" }): LlmClient {
  const doFetch = o.fetch ?? fetch;
  const base = (o.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  return {
    model: o.model,
    async complete(req: LlmRequest, opts: CompleteOptions = {}): Promise<LlmResponse> {
      try {
        return await attempt(req, opts);
      } catch (e) {
        // the provider rejected the model's tool-call JSON but told us what it wrote: recover the call if it is unambiguous
        if (e instanceof LlmError && e.failedGeneration && req.tools?.length) {
          const toolCalls = repairToolCalls(e.failedGeneration, req.tools.map((t) => t.name));
          if (toolCalls.length) return { text: "", toolCalls, usage: { inputTokens: 0, outputTokens: 0 }, model: o.model, stopReason: "tool_calls_repaired" };
        }
        throw e;
      }
    },
  };

  /** One provider call, with a hard time limit: a request that hangs for minutes is an error to retry, not latency to wait for. */
  async function attempt(req: LlmRequest, opts: CompleteOptions): Promise<LlmResponse> {
    const limit = AbortSignal.timeout(o.timeoutMs ?? 90_000);
    try {
      return await attemptOnce(req, opts, req.signal ? AbortSignal.any([req.signal, limit]) : limit);
    } catch (e) {
      if (limit.aborted && !req.signal?.aborted) throw new LlmError(`LLM request timed out after ${o.timeoutMs ?? 90_000} ms`, 408); // retryable: the next attempt may be quick
      if (req.signal?.aborted) throw new TurnAbortedError(); // the whole turn ran out of time: nothing to retry
      throw e;
    }
  }

  async function attemptOnce(req: LlmRequest, opts: CompleteOptions, signal: AbortSignal): Promise<LlmResponse> {
    {
      const res = await doFetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${o.apiKey}` },
        signal,
        body: JSON.stringify({
          model: o.model,
          [o.maxTokensParam ?? "max_tokens"]: req.maxTokens,
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(o.reasoningEffort ? { reasoning_effort: o.reasoningEffort } : {}),
          messages: toOpenAiMessages(req.system, req.messages),
          ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
          stream: true,
          stream_options: { include_usage: true },
        }),
      });
      if (!res.ok) throw await httpError(res);

      let text = "";
      let inputTokens = 0, outputTokens = 0, stopReason = "";
      const calls = new Map<number, { id: string; name: string; json: string; extra?: unknown }>();
      await readSse(res, (data) => {
        if (data === "[DONE]") return;
        let ev: Wire;
        try { ev = JSON.parse(data); } catch { return; }
        if (ev.error) {
          const err = new LlmError(`stream error: ${ev.error.message ?? data}`);
          if (typeof ev.error.failed_generation === "string") err.failedGeneration = ev.error.failed_generation;
          throw err;
        }
        if (ev.usage) {
          inputTokens = ev.usage.prompt_tokens ?? inputTokens;
          outputTokens = ev.usage.completion_tokens ?? outputTokens;
          // hidden reasoning tokens (Gemini 3) are billed and rate-limited but missing from completion_tokens: total - prompt is the truth
          if (typeof ev.usage.total_tokens === "number") outputTokens = Math.max(outputTokens, ev.usage.total_tokens - inputTokens);
        }
        const choice = ev.choices?.[0];
        if (!choice) return;
        const delta = choice.delta ?? {};
        if (typeof delta.content === "string" && delta.content) { text += delta.content; opts.onText?.(delta.content); }
        for (const tc of delta.tool_calls ?? []) {
          const c = calls.get(tc.index ?? 0) ?? { id: "", name: "", json: "" };
          if (tc.id) c.id = tc.id;
          if (tc.extra_content) c.extra = tc.extra_content; // Gemini 3: the thought_signature that must come back with this call
          if (tc.function?.name) c.name += tc.function.name;
          if (tc.function?.arguments) c.json += tc.function.arguments;
          calls.set(tc.index ?? 0, c);
        }
        if (choice.finish_reason) stopReason = choice.finish_reason;
      });
      const toolCalls: ToolCall[] = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, arguments: parseArgs(c.json), ...(c.extra ? { providerData: c.extra } : {}) }));
      return { text, toolCalls, usage: { inputTokens, outputTokens }, model: o.model, stopReason };
    }
  }
}
