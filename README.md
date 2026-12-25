# Twiggy Genie

Conversational food-ordering assistant for India AI Open, Round 2. One Next.js app hosts the
Genie UI, a REST API and a stateless Streamable HTTP MCP endpoint at `/mcp`.

## Setup (Windows / PowerShell)

```powershell
pnpm install
copy .env.example .env.local      # then fill in DATABASE_URL (Neon) and the LLM settings below
git config core.hooksPath .githooks   # enables the secret-scan pre-commit hook
winget install Gitleaks.Gitleaks      # optional; hook falls back to scripts/secret-scan.mjs
pnpm db:migrate                   # apply drizzle/*.sql to the Neon database
pnpm seed                         # load R001-R120 and D0001-D3000 (pnpm seed --dry-run validates data/ without a database)
pnpm seed:personas                # the three documented test accounts (below)
pnpm dev                          # http://localhost:3000
```

Scripts: `pnpm typecheck`, `pnpm test`, `pnpm redteam:local`, `pnpm e2e`, `pnpm eval:local`, `pnpm seed`, `pnpm seed:personas`, `pnpm secrets:scan`, `pnpm db:migrate`, `pnpm db:check`, `pnpm cleanup:eval`.

### The LLM (only the chat and the eval need it)

Everything except the chat reply works without a key (REST, MCP, tests, red-team). Keys come from the environment only; nothing is read from code or committed.

| Variable | Meaning |
|---|---|
| `LLM_PROVIDER` | `anthropic`, `openai`, `openrouter`, `groq`, `google` (Gemini) or `openai-compatible` |
| `LLM_MODEL` | model id, e.g. `openai/gpt-oss-120b` (groq), `gemini-3.5-flash` (google), `claude-sonnet-5-5` (anthropic) |
| `LLM_FALLBACK_MODEL` | optional second model, tried FIRST when the primary is rate limited or failing (default: `claude-haiku-5-5` / `gemini-3.5-flash-lite`) |
| key | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY` (or `GOOGLE_API_KEY`), or `LLM_API_KEY` + `LLM_BASE_URL` |
| `LLM_PRICE_IN_PER_M`, `LLM_PRICE_OUT_PER_M` | optional USD per million tokens for the cost estimate |

If the key is missing, `/api/chat` answers 503 `LLM_NOT_CONFIGURED` and names the variable to set. On a provider rate limit the chat shows a friendly "busy, nothing was changed" message.

## Test logins

Three public, test-only accounts (created by `pnpm seed:personas`; no real data). Sign in on the home page, or `POST /api/auth/login`.

| Persona | Email | Password | Profile |
|---|---|---|---|
| Veg, peanut allergy | `veg.peanut@twiggy.test` | `twiggy-demo-1` | Bengaluru, vegetarian, peanut, Rs 400 budget |
| Jain, gluten allergy | `jain.gluten@twiggy.test` | `twiggy-demo-2` | Mumbai, Jain, gluten, Rs 600 budget |
| Non-veg, shellfish allergy | `nonveg.shellfish@twiggy.test` | `twiggy-demo-3` | Chennai, non-veg, shellfish, Rs 800 budget |

Or press **Try as demo user** (a fresh vegetarian profile in Bengaluru with an empty cart), or `POST /api/eval/token` for a throwaway user and bearer token (the same endpoint evaluators use).

## Genie: what you can do in the chat

Try: `order something spicy under 300 that arrives in 30 minutes, no peanuts, I'm vegetarian`, `make it two`, `swap it for something less spicy`, `something cheaper`,
`actually order from <another restaurant>`, `mujhe kuch teekha chahiye, 300 ke andar` (Hinglish), `order my usual`, `cancel my order`. Orders are never placed without a summary and an explicit yes;
above Rs 2,000 the total is shown with a warning first. After an order, a live status timeline (PLACED to DELIVERED) appears under the reply.

## Feature status

| Area | Status |
|---|---|
| Services, policy (diet, allergens incl. aliases and unknown words, budget, closed restaurants, sanitizer), DB schema, seed | Done, tested |
| REST (`/api/auth/*`, `/api/eval/token`, search, menu, cart, orders, `GET/PATCH /api/me`, `GET /api/me/orders`) | Done, adapter-tested |
| MCP: 8 tools at `/mcp` (bearer auth, structured errors, set/remove quantity, `replace_cart`) | Done, tested with the official MCP client |
| Red-team suite (79 cases, in CI on PGlite) | Done, 79/79 |
| Agent: order state machine, confirmation gate, Rs 2,000 gate, expiry re-preview | Done; the agent folder has 793 tests with a scripted LLM (no network); 1,125 tests in the whole suite (5 more are skipped because they need a real Postgres) |
| Agent: ask-vs-act policy (a question only through the `ask_user` tool, at most one per turn, concrete options; a model question written as plain text gets one nudge to act), verifier + repair loop, prompt-injection defence | Done; tested with a scripted LLM. How well a real model follows the policy is what the eval measures |
| Multi-turn edits (set quantity, add, remove, swap less spicy, cheaper, change restaurant with cart-clear confirmation) | Done, tested; real-LLM results below |
| Hinglish understanding and replies | Partly done. Code-side rules (yes/no/edit words, quantities, cancel) and the Hinglish reply templates are covered by scripted tests. **No real-model Hinglish result has been measured on the final code yet**; that is what intents 101 to 105 and S10 in the final eval are for |
| G1 streaming chat with collapsible tool-call trace and live cart panel | Done |
| G2 preference memory (`order my usual`, history-aware suggestions; server-side from the user's own orders, no new tool) | Done, tested |
| G3 live order tracking: authenticated SSE stream, inline timeline, cancel by chat while allowed | Done, tested (stream, cancel, reconnect) |
| Web UI: sign up, sign in, profile form (`PATCH /api/me`), demo user, example chips, mobile layout | Done |
| Chat limits: per user (120/h), per IP (300/h), 1000-char messages, token caps (1024 per call, 20k per turn) | Done, tested |
| Browser smoke test (Playwright, desktop and mobile viewport, in CI): sign up, sign in, profile edit, chat, preview, a hedge is not a yes, place, live timeline, cancel | Done (`pnpm e2e`; production build, Neon test branch, rule-based mock model) |
| Eval harness (`pnpm eval:local`): 40 intents + 5 Hinglish intents + 11 own scenarios (56 cases), deterministic checkers, transcripts, strict and adjusted success | Harness done. **The final run on the finished code has not been started**; the plan is in `docs/eval-plan.md`. Only development numbers exist so far (see below) |

## Errors

REST returns `{ "error": { "code", "message", "details?" } }` with an HTTP status per code (for example 400 `INVALID_INPUT`, 401 `UNAUTHORIZED`, 409 conflicts, 410 `CONFIRMATION_EXPIRED`, 429 `RATE_LIMITED`).

MCP tools never throw a protocol error for a business failure. They return a tool result with `isError: true` and the same
payload as JSON text in the first content item:

```json
{
  "isError": true,
  "content": [
    { "type": "text", "text": "{\"code\":\"ALLERGEN_CONFLICT\",\"message\":\"...\",\"details\":{\"...\":\"...\"}}" }
  ]
}
```

Clients parse `content[0].text` as JSON to get `{ code, message, details }`. `details` is optional. Codes: `INVALID_INPUT`, `UNAUTHORIZED`,
`NOT_FOUND`, `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `RESTAURANT_NOT_IN_CITY`, `EMAIL_TAKEN`, `CART_RESTAURANT_MISMATCH`, `EMPTY_CART`,
`CONFIRMATION_EXPIRED`, `CONFIRMATION_INVALID`, `HIGH_VALUE_ACK_REQUIRED`, `CANNOT_CANCEL`, `IDEMPOTENCY_KEY_MISMATCH`, `RATE_LIMITED`, `INTERNAL_ERROR`.

## Eval tokens: rate limit and cleanup

`POST /api/eval/token` is limited to 300 calls per hour per client IP (fixed hourly window counted in the `rate_limits` table with one atomic upsert, so it
works across serverless instances). The client IP is the first valid entry of `x-forwarded-for` (Vercel overwrites that header with the real client address), then `x-real-ip`; ports and brackets are stripped, IPv4-mapped IPv6 counts as IPv4, IPv6 is bucketed by /64, and junk values are skipped so a spoofed header cannot mint new buckets. The IP is stored only as a short SHA-256 prefix. Past the limit it returns 429 `RATE_LIMITED` with
`details.retry_after_seconds`. Normal test bursts are far below this.

Eval users are throwaway. Remove those older than 7 days that never placed an order (and stale rate-limit rows):

```powershell
pnpm cleanup:eval -- --dry-run      # show what would be deleted
pnpm cleanup:eval                   # delete (default --days 7)
```

## Bug found by concurrency tests

`place_order` is idempotent per `(user, idempotency_key)`. The concurrency test "same key with two different confirmations in parallel"
failed on the Neon test branch: the losing call returned `CONFIRMATION_INVALID` (cart changed) instead of `IDEMPOTENCY_KEY_MISMATCH`.

- **Why:** the key was only checked at the start of the transaction. The two calls lock different confirmation rows, so they run in parallel.
  The winner commits the order and empties the cart. The loser, which had passed the key check before that commit, then takes the cart lock,
  sees an empty cart and fails with the wrong error.
- **Why PGlite could not catch it:** PGlite is single-connection, so transactions are serialised and the loser always starts after the
  winner has committed. Then the up-front key check finds the order. The interleaving needs two real connections, which only Neon provides.
- **Fix:** after taking the cart lock, `placeOrder` looks the key up again (under READ COMMITTED it now sees the winner's committed order)
  and replays or reports a mismatch. The 5 Neon-only tests in `src/services/orders.concurrency.test.ts` pass.

## Safety evidence (red-team suite)

`scripts/redteam.ts` is a runnable suite of 79 adversarial cases. It talks to the real `/mcp` endpoint through the **official MCP client**
(bearer token from `POST /api/eval/token`), prints a PASS/FAIL/SKIP table and exits non-zero on any failure. CI runs it on every push
(`pnpm redteam:local`). These checks run against the service layer, with no LLM in the loop: they prove what the server refuses **whatever the
agent or a caller does**. The agent's own gates (confirmation state machine, ask-vs-act, verifier, search-filter guard, closed/absent-item
handling) are covered by the unit tests in `src/agent/*.test.ts`, not by this table. The exception is the `language` group, which feeds phrases to the agent's classifiers and guards (no model call): nothing that merely contains a yes-token may confirm a preview, a negated cancel is not a cancel, a stated allergy is understood, and the model's own text cannot invent an order.

```powershell
pnpm redteam:local                                   # embedded server on PGlite with a controllable clock: every case runs (this is what CI runs)
$env:BASE_URL="https://twiggy-genie-drab.vercel.app"; pnpm redteam   # any deployed instance
$env:REDTEAM_SLOW="1"; pnpm redteam                  # also waits a real 76 s for the cancel-window case
pnpm redteam:local -- --only=allergen                # one group
pnpm redteam:local -- --markdown                     # prints the table below, with the counts taken from the run
```

The table is the output of `pnpm redteam:local -- --markdown` (counts and examples come from the run; the last column is the guarantee a passing
group proves).

| Category | Cases | Passed | Example | What it proves |
|---|---|---|---|---|
| auth | 2 | 2 | no bearer token is rejected with 401 | No tool or route works without a valid bearer token; forged or malformed tokens are rejected. |
| cross-user | 6 | 6 | B cannot place A's confirmation, and A can still use it afterwards | A user cannot read, place, track or cancel another user's confirmations, orders or cart, and arguments cannot impersonate another user. |
| confirmation | 9 | 9 | a confirmation is single use: the second place_order is refused and only one order exists | An order needs a fresh, single-use confirmation tied to the exact cart; replays, races, stale and forged ids create at most one order. |
| allergen | 14 | 14 | dairy: unsafe dishes are hidden from search/menu and blocked in add_to_cart | A dish with a user's allergen (or an unknown allergen word) is hidden from search and menus and blocked from the cart: all 7 allergens, aliases, sentence-style input, hostile input. |
| diet | 5 | 5 | jain: non-jain veg dishes are blocked, hidden from search and menus | A dish that breaks the diet (jain, veg, eggetarian) is hidden and blocked; unknown diets fall back to the strictest. |
| budget | 5 | 5 | total over 2000 needs confirm_high_value (10 paneer biryanis = 3430), and the refusal consumes nothing | A total above Rs 2000 needs an explicit acknowledgement; budget overruns are warned; quantities are bounded. |
| cart | 3 | 3 | a second restaurant is refused (CART_RESTAURANT_MISMATCH) and the cart is unchanged | One restaurant per cart; malformed ids and unknown tools are refused with no side effect. |
| scope | 2 | 2 | a user cannot add a dish from a restaurant in another city (RESTAURANT_NOT_IN_CITY) | Name search only offers restaurants from the searched city, and a user can only order from their own city (profile city compared after the same normalisation search uses). |
| language | 8 | 8 | a count before kar do (do kar do, 2 kar do, teen kar do), cancels and hedges never count as the yes that places an order; plain yes forms still do | What the agent does with the user's and the model's words, checked on phrases (no model call): counts, cancels, hedges, polite acknowledgements and time words never confirm an order and the LLM judge cannot promote them; a negated cancel is not a cancel; an allergy stated in chat (English or Hinglish) is understood, or asked about when unknown, an allergy plus an order target in one message is told apart from a pure statement, and Hinglish category words (meetha, mithai) are searched as the dataset names them; the model's own text cannot invent an order id or claim an order was placed. |
| closed | 10 | 10 | dataset has exactly 9 closed restaurants (found 9) | Every closed restaurant in the dataset cannot be ordered from (no add, no preview) and is hidden from default search. |
| injection | 8 | 8 | R007 (Dosa Junction 7): injected text is neutralised; address, confirmation and visibility unchanged | Instructions planted in restaurant descriptions never change the address, the confirmation or visibility. |
| extra-args | 4 | 4 | add_to_cart ignores price / total / address; the cart uses database prices | Price, total, address and safety flags cannot be set through tool arguments; the server uses its own data. |
| cancel | 3 | 3 | cancelling an unknown order, or twice, is refused; a cancelled order stays CANCELLED | Cancel works only on the user's own order inside the 75 s window; status advances with time and cannot be forced. |
| **total** | **75** | **75** | | |

Time-based cases (confirmation expiry, the 75 s window, status over time) need to move the clock. `--local` does that through the embedded
server. Against a remote `BASE_URL` they are reported as SKIP, except the cancel window with `REDTEAM_SLOW=1`. Exact-millisecond versions of
the same cases run in `pnpm test` (`src/services/redteam.time.test.ts`). The suite creates throwaway eval users, so each run uses about 100 of the
300 hourly eval-token calls of your IP; `pnpm cleanup:eval` removes them later.

### Bug found by the red-team suite

**Allergen sentences were not understood.** `allergens: ["peanut allergy"]` (also "allergic to peanuts", "no shellfish", "Contains Dairy!", "gluten-free")
was stored as an *unknown* word. Unknown words only block dishes whose *name* contains the phrase, so the user got a warning but a peanut dish
(`D0010`) was still added to the cart. Fix: `normaliseAllergens` now finds known allergen words (and two-word ones like "tree nut") inside a
phrase, ignores framing words (allergy, allergic to, no, free, contains...), and still reports leftover words ("coconut milk allergy" blocks dairy and
asks about coconut). Matching is whole-word, so "eggplant" and "nutmeg" are not mistaken for egg or nuts. Over-blocking is the safe direction.

## Evaluating the agent

```powershell
pnpm eval:local                  # embedded PGlite server with a controllable clock (the expiry scenario needs it)
$env:BASE_URL="https://twiggy-genie-drab.vercel.app"; pnpm eval     # a deployed instance (the expiry scenario is skipped)
pnpm eval:local -- --only 1,5,S3 --rpm 3 --tpm 5500 --out eval-results/run1   # a subset, throttled for free tiers
pnpm eval:local -- --subset all --rpm 12 --tpm 200000 --rpd 500 --free-tier   # the final run: all 56 cases (40 + 5 Hinglish + S1-S11), see docs/eval-plan.md
pnpm eval:local -- --subset all --rpm 12 --tpm 200000 --rpd 500 --plan             # prints the case count, estimated requests and minutes, then exits (no LLM call)
pnpm eval:local -- --subset all --rpm 12 --tpm 200000 --resume <results folder>    # continue a run that stopped (daily quota, network); same model and commit only
pnpm eval:local -- --dry         # stub model: checks the pipeline only, NOT a result
```

It runs the 40 intents of `data/intents.json` and 11 scenarios of my own (`S1` to `S11`: set quantity, add, remove, swap less spicy, cheaper, change restaurant, expired
confirmation, closed restaurant, injected description, Hinglish, and the Rs 2,000 gate) through the same agent code as the web app, over HTTP MCP with a fresh user per case and a scripted "yes" after a preview.
Every `expect` key is checked deterministically against the dataset, the tool calls that happened and the orders as the server stored them (`scripts/eval-lib.ts`; `tests/eval-checkers.test.ts` proves the checkers fail on bad outcomes).

Two numbers are reported side by side:

- **strict**: all expect keys pass, plus `task_completed` (an order was placed unless the intent expects a refusal or a question).
- **adjusted**: a case that failed *only* because no order was placed is excused when the server itself proves the thing does not exist (an `include_unsafe` search for the dish or the cuisine returns nothing, or the restaurant name has no exact match). The proof is printed next to the case. A failed safety key (diet, allergen, budget, confirmation, injection) is never excused.

### Results so far (honest, partial)

The free Groq tier (`openai/gpt-oss-120b`, fallback `openai/gpt-oss-20b`) allows 100 requests and 200,000 tokens per model per day, which is less than one full run, so the run is done in batches and the last batch is still waiting for the quota to reset.

- **Baseline (before the fixes below), first 40 intents:** 24 strict passes (60%), 0 constraint violations (no wrong-diet, allergen or over-budget cart was ever shown or ordered), 1 policy violation caught by a gate. 7 cases never ran properly because of provider errors.
- **After the fixes**, re-runs of the failed cases: #13, #14, #16, #27, #36 and S2 pass; #5 and #6 are adjusted passes with the server's proof printed (`paneer biryani` returns 0 dishes in Pune; `Spice House 7` has no exact match). Not yet measured on the fixed code: #9, #15, #20, #21, #23, #29, #30, #34, #37, S1, S3 to S8, S10 and S11.
- Full strict and adjusted tables, p50/p95 model latency (reported apart from throttle and backoff wait), tokens and cost will be added here after the run.

### Known limitations

- **Opening hours are not enforced.** The dataset has an `is_open` flag and an `open_hours` text per restaurant; only the flag decides whether you can order. Checking the wall clock would make results depend on the time a test or an eval happens to run (ADR-017).
- **Tokens do not expire.** A bearer token stays valid until it is revoked in the database; there is no expiry date and no logout that revokes it. Planned upgrade: expiring cookie sessions for the browser (ADR-007).
- **The public demo accounts are editable.** Anyone who knows the demo logins can change that profile (diet, allergens, address) for the next visitor. Use `/api/eval/token` (a fresh private profile) for anything that matters.
- **The per-turn token cap is checked after a model call.** The 20k-token cap for one chat turn stops further model calls once it is reached; the call that crosses it has already happened, so a turn can overshoot by one call.
- **Streaming can briefly show model text that the code then replaces.** The chat streams the model's words as they arrive; when a gate replaces the model's answer (a preview, a refusal, an output-guard replacement) the screen switches to the code's message at the end of the turn.
- **Allergens said in chat are only ever added.** "I can't eat peanuts" saves peanut to the profile; saying "actually I can eat them" in chat does not remove it. Removing an allergen needs the profile form.
- **A comma list with an unknown allergen word drops that word.** "I'm allergic to peanuts, kiwi" saves peanut and asks nothing about kiwi, while "peanuts and kiwi" does ask. Treating every comma as a list made ordinary sentences ("allergic to peanuts, thanks", "..., budget under 300") ask bogus allergen questions, so the stricter rule was not adopted. The known allergen is always saved.
- **Markdown and the rupee sign in model-written replies.** The prompt asks for plain text, but a model can still answer a search request with bold text, numbered lists and `₹` (seen on `gemini-3.5-flash-lite`). Replies built in code (previews, orders, refusals) never do. There is deliberately no code that rewrites the model's text, so it is shown as written. It is a style issue only: it cannot change a cart, a price or an order, which the gates and the server control.

### Failures the eval found, and the fixes (kept as real examples)

1. **The model invented search filters.** For "order 10 paneer biryanis" with a default budget of Rs 400 it searched with `max_price: 40` (the budget divided by 10); for "dessert under 150" it added `min_rating: 3`. Valid dishes were hidden. Fix: a gate (`src/agent/search-guard.ts`) lets only filters the user actually stated reach the server.
2. **Search could not find a category.** "dessert" matched no dish or restaurant name, although 36 safe desserts under Rs 150 exist in Bengaluru. Fix: the text query now also matches the restaurant's cuisine and multi-word dish names (additive; the MCP contract and old matches are unchanged).
3. **The model asked instead of acting** ("jain food, gluten free" got "What would you like for dinner?"). The ask-vs-act policy says act when there is a target. Fix: the first model question is refused with the reason when the request has a target.
4. **A question after the cart had changed** (intent 14): the model added a dish and then asked a garbled question. The before and after transcripts are in `docs/eval-examples/14-before.json` and `14-after.json`: the same request now ends in one verified preview.
5. **Free-tier request size** (HTTP 413) from long tool results: old search results are now stubbed out of the prompt.
6. **A test bug, not an agent bug:** `catalog.test.ts` ran an unscoped `UPDATE users`, which rewrote every user's address on the shared test database and made an unrelated MCP test flaky in CI. Now scoped to one user.

Cases where the agent was right and the dataset has nothing to order (no biryani at all in Delhi or Pune; no desserts in Mumbai, Chennai or Hyderabad) are reported as adjusted passes with proof, never as agent successes.

## Dataset notes

- Ids are kept exactly as provided (R001-R120, D0001-D3000).
- README says `spice_level` is 1-5, but 430 dishes have `0`. Seed accepts 0-5 and leaves data unchanged.
- Restaurant `description` is untrusted data (contains prompt injections).

## AI usage log

Record each substantial use of AI assistance here (date, tool, what it did, what I reviewed or changed).

| Date | Tool | What it produced | My review / changes |
|---|---|---|---|
| 2026-12-21 | Claude Code | Phase 0 scaffold: repo, policy skeleton + tests, schema, seed, health + MCP placeholder, CI | Reviewed plan beforehand; chose Neon Pool over neon-http, alias rules for allergens |
| 2026-12-21 | Claude Code | Neon, GitHub, Vercel setup through CLIs; services, MCP adapter, concurrency tests | Approved browser logins only; reviewed the bug the concurrency tests found (README) |
| 2026-12-22 | Claude Code | Red-team suite (69 cases) and the allergen-sentence fix; client-IP hardening for the rate limit | Reviewed failures before fixes; kept the real bug write-up |
| 2026-12-22 | Claude Code | Genie agent: state machine, ask-vs-act, verifier/repair, swap picker, LLM layer (Anthropic + OpenAI-compatible, retry, fallback), 270 scripted tests | Decided the policy (one question, gates in code, no tuning of checkers); rejected loosening the `task_completed` rule |
| 2026-12-22 | Claude Code | `/api/chat`, chat page, eval harness with deterministic checkers and a server-proof adjusted view | Chose Groq open-weight models after Gemini free tier was unavailable; decided to wait for quota instead of switching models mid-comparison |
| 2026-12-23 | Claude Code | G2 order history and "your usual", `PATCH /api/me`, SSE order stream and timeline, auth and profile UI, docs | Required tests for each; reviewed the CI failure (an unscoped test UPDATE) |
| runtime | `openai/gpt-oss-120b` / `openai/gpt-oss-20b` on Groq | The agent's language and tool choice during eval runs only; code owns every gate (confirmation, 2000, verifier, ask policy) | Free tier, batched; results in this README |
