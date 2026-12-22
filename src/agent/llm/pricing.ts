import type { Usage } from "./types";

/**
 * USD per 1M tokens. These are ASSUMED list prices used only for the cost estimate in eval reports; override with
 * LLM_PRICE_IN_PER_M / LLM_PRICE_OUT_PER_M when your contract differs. Unknown models report cost as null.
 */
const TABLE: { match: RegExp; input: number; output: number }[] = [
  { match: /haiku/i, input: 1, output: 5 },
  { match: /sonnet/i, input: 3, output: 15 },
  { match: /opus/i, input: 5, output: 25 },
  { match: /gpt-4\.1-mini|gpt-4o-mini/i, input: 0.4, output: 1.6 },
  { match: /gpt-4\.1|gpt-4o/i, input: 2.5, output: 10 },
  { match: /gemini.*flash/i, input: 0.3, output: 2.5 },
  { match: /llama|mixtral|qwen/i, input: 0.6, output: 0.8 },
];

export function estimateCostUsd(model: string, usage: Usage, env: Record<string, string | undefined> = process.env): number | null {
  const pin = Number(env.LLM_PRICE_IN_PER_M), pout = Number(env.LLM_PRICE_OUT_PER_M);
  const row = Number.isFinite(pin) && Number.isFinite(pout) && env.LLM_PRICE_IN_PER_M ? { input: pin, output: pout } : TABLE.find((r) => r.match.test(model));
  if (!row) return null;
  return (usage.inputTokens * row.input + usage.outputTokens * row.output) / 1_000_000;
}
