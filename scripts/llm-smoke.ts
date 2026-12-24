/**
 * One real agent turn against the configured LLM (no placing): proves the provider layer, tool calling and token accounting work end to end.
 *   pnpm exec tsx scripts/llm-smoke.ts "order one idli sambar"
 * Prints the model used, calls, tokens per call (reasoning tokens show up as the gap between completion tokens and visible text) and the tools called.
 */
import { createLlmFromEnv } from "../src/agent/llm/config";
import { makeAgentHarness } from "../src/agent/testing";
import { makeTestCtx } from "../tests/helpers/test-ctx";

async function main() {
  process.loadEnvFile(".env.local");
  const { client, info } = createLlmFromEnv(process.env);
  const t = await makeTestCtx({ local: true });
  const h = await makeAgentHarness(t.ctx, { diet: "veg", city: "Bengaluru" });
  const r = await h.say(client, process.argv[2] ?? "order one idli sambar");
  console.log(JSON.stringify({
    configured: info, kind: r.kind, reply: r.reply.slice(0, 240),
    model_calls: r.run.llmCalls.length, models_used: [...new Set(r.run.llmCalls.map((c) => c.model))],
    tokens_per_call: r.run.llmCalls.map((c) => ({ model: c.model, in: c.inputTokens, out: c.outputTokens, ms: c.ms })),
    totals: { input: r.run.inputTokens, output: r.run.outputTokens },
    tools: r.run.tools.map((x) => `${x.name}${x.source === "agent" ? "*" : ""}${x.ok ? "" : "!"}`), violations: r.run.violations,
  }, null, 1));
  await t.close?.();
  process.exit(0);
}
main().catch((e) => { console.error(e instanceof Error ? e.message.replace(/key=[^&\s]+/g, "key=<hidden>") : e); process.exit(1); });
