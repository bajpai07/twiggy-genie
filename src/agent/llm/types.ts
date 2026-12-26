export type JsonSchema = { type?: string; properties?: Record<string, unknown>; required?: string[]; [k: string]: unknown };
export type ToolDef = { name: string; description: string; parameters: JsonSchema };
export type ToolCall = { id: string; name: string; arguments: Record<string, unknown>; /** opaque provider data that must be sent back with this call (Gemini 3: extra_content.google.thought_signature) */ providerData?: unknown };

export type ChatMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string; isError?: boolean };

export type Usage = { inputTokens: number; outputTokens: number };
export type LlmRequest = { system: string; messages: ChatMessage[]; tools?: ToolDef[]; maxTokens: number; temperature?: number; signal?: AbortSignal };
export type LlmResponse = { text: string; toolCalls: ToolCall[]; usage: Usage; model: string; stopReason: string };
export type CompleteOptions = { onText?: (delta: string) => void };

/** Everything the agent needs from a model. Providers, retries and fallback hide behind this. */
export interface LlmClient {
  readonly model: string;
  complete(req: LlmRequest, opts?: CompleteOptions): Promise<LlmResponse>;
}

export class LlmError extends Error {
  /** The raw text a provider says the model generated when it rejected the tool call (Groq: failed_generation). */
  failedGeneration?: string;
  /** A 429 that says the DAILY quota is used up (set from the whole response body). Retrying cannot help until the quota resets. */
  dailyQuota?: boolean;
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = "LlmError";
  }
}
/** The turn's deadline passed while a call was in flight (or before it started). Never retried. */
export class TurnAbortedError extends Error {
  constructor() { super("turn aborted: deadline reached"); this.name = "TurnAbortedError"; }
}
export class MissingLlmConfigError extends Error {
  constructor(message: string, readonly envVar: string) {
    super(message);
    this.name = "MissingLlmConfigError";
  }
}
