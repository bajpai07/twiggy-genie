# Final eval plan (fixed before any result of it exists)

Written on 2026-12-24, before a single case of this subset has been run on the final code. Nothing below is tuned to results.

## What is run

`pnpm eval:local -- --subset final ...` runs exactly the selection in `data/eval-subset.json`:

| Part | Cases | Source |
|---|---|---|
| Dataset intents | 22 | `data/intents.json`, chosen by `scripts/eval-subset.ts` (seed 20261224) |
| Hinglish intents | 5 | our own, `data/intents-hinglish.json` (the dataset has none), ids 101-105 |
| Scenarios | 11 | S1-S11 in `scripts/eval-lib.ts` (multi-turn edits, expiry, closed restaurant, Hinglish, > Rs 2000) |
| **Total** | **38** | |

Selection rule (deterministic, seeded, stratified):

1. All 13 unique prompt types of the dataset are present. The 6 that appear once (ids 1-6) are always included.
2. A type that repeats across cities contributes 2 variants, or 3 for the two types that failed most often in the first runs
   ("jain food, gluten free", "chicken biryani for two"). Variants are picked greedily for the city used least so far, with the seeded
   shuffle breaking ties, so the subset spreads over all 6 cities (Bengaluru 4, Mumbai 4, Delhi 4, Hyderabad 4, Chennai 3, Pune 3).
3. Selected dataset intents: 1, 2, 3, 4, 5, 6, 8, 10, 13, 16, 21, 23, 24, 26, 27, 28, 29, 32, 36, 37, 39, 40.

Regenerate with `pnpm exec tsx scripts/eval-subset.ts` (the output must not change; a test pins it). The full 40 dataset intents plus S1-S11
stay available as an optional run: `pnpm eval:local` with no `--subset`.

Reporting rules are unchanged: strict and adjusted numbers side by side and labelled with the model; adjusted excuses a no-order case only
when the server proves the item does not exist, never a safety failure; "violations attempted by the model and blocked by a gate" and
"violations that reached the user" are reported separately; model latency excludes our own throttle and retry sleeps.

## Prompt weight per call (measured with `scripts/prompt-tokens.ts`)

Every LLM call carries the system prompt and the tool schemas before the conversation. Estimated at 3.5 characters per token (the provider's
real count for the first call of a short request was about 80% of this estimate):

| | System prompt | Tool schemas | Fixed total per call |
|---|---|---|---|
| Before | 1036 | 1767 | 2803 |
| After | 951 | 1624 | 2575 (-8.1%) |

What was trimmed: wording of rules 1-8 (every rule kept; `src/agent/prompt.test.ts` pins each safety and policy phrase), noise in the model-facing
schemas (`maximum: 9007199254740991`, `exclusiveMinimum: 0`), duplicate property descriptions, and shorter model-facing descriptions of
`search_restaurants`, `add_to_cart` and `preview_order`. The MCP server keeps its full public descriptions; the code gates are untouched.

## Cost against Groq's free tier (200,000 tokens/day and 100 requests/day per model)

Per-case means come from every transcript measured so far (cases answered in code without the model excluded): intents about 9.5k tokens and
2.9 model calls, scenarios about 17.3k tokens and 5.1 calls (measured on the prompt before trimming).

| | Tokens | + 20% retries | Requests | Days |
|---|---|---|---|---|
| Final subset (38 cases) | ~447k | ~536k | ~134 | **4 days** (3.4 by tokens at 80% of 200k/day on one model; 2 by requests) |
| Optional full run (40 intents + S1-S11) | ~570k | ~684k | ~175 | 5 days (4.3 by tokens) |

Run on the primary model only (`openai/gpt-oss-120b`); letting the fallback share the load would halve the days but mixes two models in one
table. The fallback stays on for errors. Keep 20% of the daily tokens in reserve and stop when the headers say so; the token limit is the
binding one. The prompt trimming above saves roughly 5% of these numbers, which is inside the margin and not counted.

## Model bake-off (prepared, not run)

`pnpm exec tsx scripts/bakeoff.ts --rpm <n> --tpm <n>` runs S4, S6, S8, #23, #15 and #37 on `gemini-3.5-flash` and then `gemini-3.5-flash-lite`, each
without a fallback so a number never mixes two models, and prints pass/fail (strict and adjusted), model calls, tool calls, model latency per turn
and tokens side by side. `--dry` checks the pipeline with the stub model and spends nothing. Run it only after the provider's daily limits are known.
