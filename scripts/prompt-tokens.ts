/**
 * How many tokens does every LLM call carry before the conversation even starts? System prompt + tool schemas, measured on the exact
 * request the agent sends. Estimate: ~3.5 characters per token (the same estimator the eval throttle uses); the real provider count for the
 * first call of a one-line request is printed by the eval (usage.prompt_tokens) and is the number to trust.
 *   pnpm exec tsx scripts/prompt-tokens.ts
 */
import { makeTestCtx } from "../tests/helpers/test-ctx";
import { makeAgentHarness } from "../src/agent/testing";
import { scriptedLlm } from "../src/agent/llm/fake";

const est = (chars: number) => Math.ceil(chars / 3.5);
async function main() {
const t = await makeTestCtx({ local: true });
const h = await makeAgentHarness(t.ctx, { diet: "veg", city: "Bengaluru" });
let seen: { system: string; tools: unknown[] } | null = null;
await h.say(scriptedLlm((req) => { seen ??= { system: req.system, tools: req.tools ?? [] }; return "ok"; }), "hello there");
const sys = seen!.system.length;
const tools = JSON.stringify(seen!.tools).length;
const perTool = (seen!.tools as { name: string }[]).map((x) => `${x.name}: ${est(JSON.stringify(x).length)}`).join(", ");
if (process.env.DUMP) console.log(JSON.stringify(seen!.tools));
console.log(JSON.stringify({ system_prompt_chars: sys, system_prompt_tokens_est: est(sys), tool_schema_chars: tools, tool_schema_tokens_est: est(tools), tools: (seen!.tools as unknown[]).length, fixed_tokens_per_call_est: est(sys + tools), per_tool_tokens_est: perTool }, null, 2));
await t.close?.();
process.exit(0);
}
main();
