import { anthropicClient } from "./anthropic";
import { mockLlm } from "./mock";
import { openAiClient } from "./openai";
import { type RetryOptions, withRetryAndFallback } from "./retry";
import { type LlmClient, MissingLlmConfigError } from "./types";

type Env = Record<string, string | undefined>;

const OPENAI_COMPAT: Record<string, { keyVar: string; baseUrl: string; maxTokensParam?: "max_completion_tokens" }> = {
  openai: { keyVar: "OPENAI_API_KEY", baseUrl: "https://api.openai.com/v1", maxTokensParam: "max_completion_tokens" },
  openrouter: { keyVar: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api/v1" },
  groq: { keyVar: "GROQ_API_KEY", baseUrl: "https://api.groq.com/openai/v1" },
  gemini: { keyVar: "GEMINI_API_KEY", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  "openai-compatible": { keyVar: "LLM_API_KEY", baseUrl: "" },
};
const PROVIDERS = ["anthropic", ...Object.keys(OPENAI_COMPAT)];
const DEFAULT_MODEL: Record<string, string> = { anthropic: "claude-sonnet-5-5", gemini: "gemini-3.5-flash" };
const DEFAULT_FALLBACK: Record<string, string> = { anthropic: "claude-haiku-5-5", gemini: "gemini-3.5-flash-lite" };
const ALIASES: Record<string, string> = { google: "gemini" };

/** Picks the provider from LLM_PROVIDER, or from whichever known key is present. Keys come from the environment only. */
export function resolveProvider(env: Env): string {
  const raw = env.LLM_PROVIDER?.trim().toLowerCase();
  const explicit = raw ? (ALIASES[raw] ?? raw) : raw;
  if (explicit) {
    if (!PROVIDERS.includes(explicit)) throw new MissingLlmConfigError(`LLM_PROVIDER='${explicit}' is not supported. Use one of: ${PROVIDERS.join(", ")}.`, "LLM_PROVIDER");
    return explicit;
  }
  if (env.ANTHROPIC_API_KEY) return "anthropic";
  for (const p of ["openai", "openrouter", "groq", "gemini"]) if (env[OPENAI_COMPAT[p]!.keyVar]) return p;
  throw new MissingLlmConfigError("No LLM configured. Set LLM_PROVIDER (anthropic | openai | openrouter | groq | google | openai-compatible) and its API key, for example ANTHROPIC_API_KEY.", "LLM_PROVIDER");
}

function build(provider: string, model: string, env: Env, fetchImpl?: typeof fetch, timeoutMs?: number): LlmClient {
  if (provider === "anthropic") {
    const apiKey = env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new MissingLlmConfigError("ANTHROPIC_API_KEY is not set (needed because LLM_PROVIDER=anthropic).", "ANTHROPIC_API_KEY");
    return anthropicClient({ apiKey, model, baseUrl: env.LLM_BASE_URL, fetch: fetchImpl });
  }
  const spec = OPENAI_COMPAT[provider]!;
  const apiKey = env[spec.keyVar] || (provider === "gemini" ? env.GOOGLE_API_KEY : undefined);
  if (!apiKey) throw new MissingLlmConfigError(`${spec.keyVar} is not set (needed because LLM_PROVIDER=${provider}).`, spec.keyVar);
  const baseUrl = env.LLM_BASE_URL || spec.baseUrl;
  if (!baseUrl) throw new MissingLlmConfigError("LLM_BASE_URL is not set (needed for LLM_PROVIDER=openai-compatible).", "LLM_BASE_URL");
  // Gemini 3 models think before answering and bill those tokens against max_tokens: "minimal" keeps tool-calling turns fast and cheap.
  // LLM_REASONING_EFFORT overrides it (minimal | low | medium | high); "default" sends nothing and uses the provider's own default.
  const effort = (env.LLM_REASONING_EFFORT ?? (provider === "gemini" ? "minimal" : "default")).trim().toLowerCase();
  return openAiClient({ apiKey, model, baseUrl, fetch: fetchImpl, maxTokensParam: spec.maxTokensParam, ...(timeoutMs ? { timeoutMs } : {}), ...(effort && effort !== "default" ? { reasoningEffort: effort } : {}) });
}

export type LlmInfo = { provider: string; model: string; fallbackModel: string | null };

/** The one LLM the app and the eval script use: LLM_PROVIDER / LLM_MODEL, optional LLM_FALLBACK_MODEL, 429 retry built in. */
export function createLlmFromEnv(env: Env = process.env, opts: { fetch?: typeof fetch; retry?: RetryOptions; /** per provider attempt; default 90 s (the eval driver). The chat path passes a much smaller one. */ callTimeoutMs?: number } = {}): { client: LlmClient; info: LlmInfo } {
  if (env.LLM_PROVIDER?.trim().toLowerCase() === "mock") {
    // test-only: never on Vercel, never without the explicit switch
    if (env.E2E_MOCK_LLM !== "1" || env.VERCEL) throw new MissingLlmConfigError("LLM_PROVIDER=mock is only for the browser smoke test (E2E_MOCK_LLM=1, not on Vercel).", "LLM_PROVIDER");
    return { client: mockLlm(), info: { provider: "mock", model: "mock", fallbackModel: null } };
  }
  const provider = resolveProvider(env);
  const model = env.LLM_MODEL?.trim() || DEFAULT_MODEL[provider];
  if (!model) throw new MissingLlmConfigError(`LLM_MODEL is not set (needed for LLM_PROVIDER=${provider}).`, "LLM_MODEL");
  const fallbackModel = env.LLM_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK[provider] || null;
  const primary = build(provider, model, env, opts.fetch, opts.callTimeoutMs);
  const fallback = fallbackModel && fallbackModel !== model ? build(provider, fallbackModel, env, opts.fetch, opts.callTimeoutMs) : null;
  return { client: withRetryAndFallback(primary, fallback, opts.retry), info: { provider, model, fallbackModel: fallback ? fallbackModel : null } };
}
