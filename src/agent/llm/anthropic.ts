import { repairJsonObject } from "./repair";
import { readSse } from "./sse";
import { type ChatMessage, type CompleteOptions, type LlmClient, LlmError, type LlmRequest, type LlmResponse, type ToolCall } from "./types";
import { isDailyQuotaText } from "./retry";
import type { Wire } from "../wire";

type Block = { type: string; [k: string]: unknown };

/** Anthropic wants tool results as user-role blocks, merged when they follow each other. */
export function toAnthropicMessages(messages: ChatMessage[]): { role: "user" | "assistant"; content: string | Block[] }[] {
  const out: { role: "user" | "assistant"; content: string | Block[] }[] = [];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant") {
      const blocks: Block[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.arguments });
      out.push({ role: "assistant", content: blocks.length ? blocks : "(no text)" });
    } else {
      const block: Block = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) };
      const last = out[out.length - 1];
      if (last && last.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) last.content.push(block);
      else out.push({ role: "user", content: [block] });
    }
  }
  return out;
}

export function anthropicClient(o: { apiKey: string; model: string; baseUrl?: string; fetch?: typeof fetch }): LlmClient {
  const doFetch = o.fetch ?? fetch;
  return {
    model: o.model,
    async complete(req: LlmRequest, opts: CompleteOptions = {}): Promise<LlmResponse> {
      const res = await doFetch(`${o.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": o.apiKey, "anthropic-version": "2023-06-01" },
        signal: req.signal,
        body: JSON.stringify({
          model: o.model,
          max_tokens: req.maxTokens,
          system: req.system,
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          messages: toAnthropicMessages(req.messages),
          ...(req.tools?.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
          stream: true,
        }),
      });
      if (!res.ok) throw await httpError(res);

      let text = "";
      let inputTokens = 0, outputTokens = 0, stopReason = "";
      const blocks = new Map<number, { id: string; name: string; json: string }>();
      await readSse(res, (data) => {
        let ev: Wire;
        try { ev = JSON.parse(data); } catch { return; }
        if (ev.type === "message_start") inputTokens = ev.message?.usage?.input_tokens ?? 0;
        else if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") blocks.set(ev.index, { id: ev.content_block.id, name: ev.content_block.name, json: "" });
        else if (ev.type === "content_block_delta") {
          if (ev.delta?.type === "text_delta") { text += ev.delta.text; opts.onText?.(ev.delta.text); }
          else if (ev.delta?.type === "input_json_delta") { const b = blocks.get(ev.index); if (b) b.json += ev.delta.partial_json ?? ""; }
        } else if (ev.type === "message_delta") {
          outputTokens = ev.usage?.output_tokens ?? outputTokens;
          stopReason = ev.delta?.stop_reason ?? stopReason;
        } else if (ev.type === "error") throw new LlmError(`anthropic stream error: ${ev.error?.message ?? data}`);
      });
      const toolCalls: ToolCall[] = [...blocks.values()].map((b) => ({ id: b.id, name: b.name, arguments: parseArgs(b.json) }));
      return { text, toolCalls, usage: { inputTokens, outputTokens }, model: o.model, stopReason };
    },
  };
}

export const parseArgs = (json: string): Record<string, unknown> => {
  if (!json.trim()) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return repairJsonObject(json) ?? {}; // first balanced object, trailing text and trailing commas dropped
  }
};

export async function httpError(res: Response): Promise<LlmError> {
  const full = await res.text().catch(() => "");
  const body = full.slice(0, 300);
  const ra = res.headers.get("retry-after");
  const seconds = ra && /^\d+(\.\d+)?$/.test(ra) ? Number(ra) : undefined;
  const err = new LlmError(`LLM HTTP ${res.status}: ${body}`, res.status, seconds !== undefined ? seconds * 1000 : undefined);
  if (res.status === 429 && isDailyQuotaText(full)) err.dailyQuota = true; // the quota id can sit past the 300 characters kept in the message
  try { const fg = JSON.parse(full)?.error?.failed_generation; if (typeof fg === "string") err.failedGeneration = fg; } catch { /* not JSON */ }
  return err;
}
