# Architecture

Three pieces, one deployment (Next.js on Vercel, Postgres on Neon):

```
 1. Genie (agent + chat UI)            2. REST adapters                 3. MCP server (/mcp)
 ┌───────────────────────────┐        ┌───────────────────┐            ┌────────────────────┐
 │ browser chat page         │        │ /api/auth/*       │            │ 8 tools, bearer    │
 │  └ POST /api/chat (NDJSON)│        │ /api/me, /orders… │            │ search_restaurants │
 │ src/agent: runTurn()      │        │ /api/orders/:id/  │            │ get_menu add_to_cart│
 │  code: gates, ask policy, │        │   stream (SSE)    │            │ view_cart          │
 │  verifier, rendering      │        └─────────┬─────────┘            │ preview_order      │
 │  LLM: language + tools    │                  │                      │ place_order        │
 └─────────────┬─────────────┘                  │                      │ track_order        │
               │ MCP client, user's own bearer  │                      │ cancel_order       │
               └────────────────────────────────┼──────────────────────┴─────────┬──────────┘
                                                ▼                                 ▼
                                  src/services  (business logic, one place)  ──>  src/db (Drizzle + Neon Pool)
                                                │
                                                └─> src/policy (pure rules: diet, allergens, budget, closed, sanitizer, order status)
```

The agent is **just another MCP client**: `src/agent/mcp-client.ts` uses the official MCP client against `/mcp` (in-process in the web app, over HTTP in `scripts/eval.ts`) with the user's own token, so every rule the server enforces
for REST and MCP applies to the chat too. REST routes and MCP tools are thin adapters (parse with zod, call a service, shape output). Business rules live in `src/policy` and `src/services`, never in prompts or route handlers.

## Data model (Postgres, `src/db/schema.ts`)

```
users ──< api_tokens                (sha256 of the token only)
users ──1 carts ──< cart_items ──> dishes ──> restaurants      (one restaurant per cart)
users ──< confirmations             (id, cart_hash, total, expires_at, used_at)
users ──< orders ──< order_items    (price + name snapshots; orders.confirmation_id UNIQUE; UNIQUE(user_id, idempotency_key))
rate_limits (key, window_start, hits)   PK(key, window_start): fixed hourly windows, atomic upsert
restaurants(120, 9 closed) ──< dishes(3000)   seeded from data/, never written by users
```

Status of an order is not stored: it is derived from `placed_at`, `cancelled_at` and the clock (ADR-002). The delivery address is copied from `users.address` when the order is placed.

## The agent (`src/agent`)

Hybrid on purpose: the LLM does language and tool choice; **code owns everything that must be exact** (which tools may run, when an order may be placed, what the summary says).

### Order state machine

```
            add/edit cart, preview verified
 browsing ───────────────────────────────────> awaiting_confirmation ──┐
    ▲   ▲                                         │   │    │           │ explicit yes AFTER the summary,
    │   │  any non-yes (maybe, wait, a question,  │   │    │           │ cart hash unchanged, not expired,
    │   └─ a change, a new item) voids the        │   │    │           │ (> Rs 2000: the yes follows the total)
    │      confirmation and re-previews           │   │    │           ▼
    │                                  cart changes   │  expired ──> auto re-preview + ask again
    └───────────────────── placed <──────────────────┴────┴───── place_order (made by code, not by the model)
```

`checkPlaceGate` (`src/agent/state.ts`) is the only way to `place_order`: phase is `awaiting_confirmation`, the confirmation id is the one we issued, the latest user message is an explicit yes (deterministic English + Hinglish classifier; only when it says "unclear" for a short reply with no hedge, question, change or "no" in it is an LLM judge asked, and its answer is used only if it is exactly YES), the yes arrives in a later turn than the summary, the cart hash is unchanged and the confirmation has not expired. Above Rs 2,000 the summary carries the total and a warning, and only a yes after it sends `confirm_high_value`.
If the judge errors or answers anything else, the deterministic result ("unclear", which is not a yes) stands, so a judge failure can never place an order; an unexpected judge answer only costs the user one more "yes".

### Ask-vs-act rubric (`src/agent/ask.ts`, `search-guard.ts`)

| Situation | Behaviour |
|---|---|
| target (dish, cuisine, diet or mood) + quantity (default 1) + location (profile) | **ACT**: search, pick the best by rating then ETA, add, preview; the preview states the assumptions and shows 2 alternatives |
| budget, spice, ETA not stated | never asked: the profile default or no limit; stated in the preview |
| no target ("something nice") | **ASK once**, 3 concrete options from the profile diet, the time of day (IST) and past orders; no cart or order call before the answer |
| "make it two" with nothing to refer to | ASK once |
| restaurant name with several close matches ("Spice House 7") | ASK once, "did you mean A or B"; a name typed in full is taken as exact |
| unknown allergen word | ASK once what it means; until answered, matching dishes are blocked |
| nothing satisfies the hard limits | ASK once, offering the closest relaxation that does return results ("up to Rs 180?") |
| switch restaurant with a non-empty cart | ASK once to confirm the cart will be cleared; `replace_cart` is stripped unless the user said yes |
| what the profile already answers (diet, city, allergens) | never asked: the model's question is refused and replaced |

Exactly one question per turn (`oneQuestion`). A model-initiated question is refused once when the request already has a target. Hard search filters (price, ETA, rating) may only come from what the user said (`sanitizeSearchArgs`).

### Verifier and repair (`src/agent/verifier.ts`)

Before any summary is shown the cart is re-checked against the profile and the user's stated limits: diet, allergens (including unknown words), over budget or ETA, "spicy" = spice level at least 4, restaurant open, totals equal to the server's.
A rejected cart is fed back to the model with the exact reasons for up to 2 repairs; if it still fails the user is told plainly and offered alternatives. An unsafe cart is never shown.

### Prompt-injection defence

Restaurant text arrives pre-sanitised from the server with an `injection_flagged` marker; flagged descriptions are withheld from the model entirely and descriptions are dropped from model-facing search results. The delivery address comes from the profile only (the server ignores any
address argument); instructions found in tool results are data, not commands; the system prompt says so, and the gates above do not depend on the model obeying it.

### Defense in depth: a greeting that invented a preview

Found while testing Gemini 3.5 live: the message "hello" produced an idli sambar preview. The ask-vs-act gate decides whether a request "has a target" by what it does NOT look like (a vague phrase), so a greeting counted as a target, the model's clarifying question was refused with ACT_INSTEAD, and the model, told to act, invented an order. That is the first layer failing. The second layer held: the model can only put things in a cart and ask for a preview; `place_order` needs the user's own explicit yes to a preview that was just shown, decided in code, so nothing was ordered and nothing was charged. Fixes: greetings, thanks and "what can you do" are now targetless and answered in code (one question with options, zero model calls); the confirmation gate stays the layer that does not depend on the gate before it. Tests pin both layers: `ask.test.ts` and "a greeting is answered in code" (layer one), and "a model that turns a chatty non-order message into a cart still cannot place it" (layer two, with the ask gate deliberately bypassed).

### Instrumentation

Every turn returns a `RunRecord`: steps, LLM calls and tools (with source `model` or `agent`, and `blocked`), tokens, latency, estimated cost and policy violations. `scripts/eval.ts` aggregates them (model latency apart from throttle wait).

## ADRs

Status values: Accepted, Proposed (to be confirmed when implemented).

### ADR-001 Stateless MCP over Streamable HTTP (Accepted)
Each HTTP request builds a fresh low-level `Server` + `WebStandardStreamableHTTPServerTransport`
(`sessionIdGenerator: undefined`, JSON responses), authenticated by its `Authorization: Bearer` token (401 +
`WWW-Authenticate` otherwise). No session ids, so it fits serverless; all state lives in Postgres. Verified against SDK 1.32.3.
The 8 tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`,
`track_order`, `cancel_order`) are thin wrappers over services with zod input and output schemas. We register
`tools/list` and `tools/call` ourselves instead of using `McpServer.registerTool` so that invalid input also yields a structured
error. Successes return `structuredContent` (validated against the output schema) plus a JSON text copy. Failures return
`isError: true` with the JSON `{code, message, details}` as text and NO `structuredContent`, because MCP clients validate any
`structuredContent` against the success `outputSchema`. The user id comes from the token; unknown arguments such as
`address`, `total` or `price` are stripped by zod before reaching a service.

### ADR-002 Derived order-status simulator (Accepted)
Status is a pure function of `placed_at`, `cancelled_at` and `now` (`src/policy/order-status.ts`):
PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED, or CANCELLED. No worker or cron.
Step lengths default to 30/45/60/60 seconds (cancel window PLACED + ACCEPTED = 75 s, delivered after ~3.25 min); override with `STATUS_STEPS`
(JSON seconds) or divide all by `SIM_SPEED`. Cancel is allowed only while PLACED or ACCEPTED.

### ADR-003 Confirmation-id design (Accepted)
`preview_order` revalidates diet, allergens (including unknown allergen words) and restaurant status, then stores a
confirmation: id `cnf_` + 128 random bits, `user_id`, `cart_hash` (SHA-256 of restaurant + sorted dish/qty/price),
total, `expires_at` = now + 5 min, `used_at`.
`place_order` runs in ONE transaction: lock the confirmation row `FOR UPDATE`; idempotency by `idempotency_key`: the key is stored with a
fingerprint = sha256(confirmation id + its cart hash). Same user + key + same fingerprint returns the original order;
same key + different fingerprint returns `IDEMPOTENCY_KEY_MISMATCH`; neither consumes a confirmation; then require same user, unused, unexpired, cart hash unchanged,
rules re-run, total above 2000 rupees needs `confirm_high_value`; insert order + item snapshots, mark used, clear the cart.
A failed attempt throws and rolls back, so it never consumes a confirmation. Unknown, foreign, used and changed-cart
cases all return `CONFIRMATION_INVALID` (no existence leak); late ones return `CONFIRMATION_EXPIRED`.
Backstops: unique `orders.confirmation_id` and unique `(user_id, idempotency_key)`.
Tests: the FOR UPDATE lock is proven only on a real Postgres (`TEST_DATABASE_URL`); PGlite serialises queries.

### ADR-004 Policy in code, not in the prompt (Accepted)
Diet, allergen, 2000 rupee limit, closed-restaurant and injection checks are enforced in `src/policy`
inside services, so a jailbroken or confused model cannot bypass them. Prompts only guide tone.
Unknown allergen words return an explicit "ask the user" result instead of being ignored; "nuts" maps to
both peanut and tree_nut.

### ADR-005 ETA formula (Accepted)
`ETA = prep + travel`, always reported as `{prep, travel, total}` minutes.
- `travel = ceil(haversine_km * 3)` (about 20 km/h average).
- Destination: the user's profile address coordinates if present, else the centroid of that city's restaurants.
- Cart ETA uses the MAX `prep_minutes` of its items; search filters on ETA per dish (dish prep + travel).
- Delivery address always comes from the user profile, never from tool arguments or restaurant text.

### ADR-006 neon-serverless Pool (WebSocket), not neon-http (Accepted)
`place_order` needs interactive transactions (check stock/policy, write order and items atomically).
neon-http only supports non-interactive batches, so we use the `Pool` driver with `ws` on Node
(`runtime = 'nodejs'`).

### ADR-007 Bearer tokens for web UI and MCP (Accepted, upgrade planned)
One credential type: an opaque `tg_...` token, stored only as a SHA-256 hash, sent as `Authorization: Bearer`.
The web UI keeps it client-side for now. Later upgrade: httpOnly, SameSite cookie sessions for the browser
(removes token exposure to XSS); MCP clients keep using bearer tokens.

### ADR-008 Lenient eval-token endpoint (Accepted)
`POST /api/eval/token` never returns 400: input is normalised (`normaliseProfileInput`), unknown diet
defaults to veg, unknown allergen words are kept in `unknown_allergens` and returned as warnings.
Only `/api/auth/signup` validates strictly.

### ADR-009 Unknown allergens are blocking and surfaced (Accepted)
A profile word we cannot map to the 7 allergens (e.g. "sesame") is stored in `users.unknown_allergens`.
`add_to_cart` blocks any dish whose name or allergen list contains that word (`ALLERGEN_CONFLICT`), and
`preview_order` returns an `unknown_allergen_warning` so the agent asks the user what they meant.

### ADR-010 Sanitizer is defence in depth (Accepted)
`sanitizeUntrustedText` removes instruction-like sentences from restaurant text (change address, skip
confirmation, claim others closed, generic) and reports `injection_flagged`. The real guarantees are structural:
address comes from the profile only, `place_order` needs a valid confirmation, open/closed comes from the DB.

### ADR-011 Hybrid agent: the model chooses, code decides (Accepted)
Prompts are advisory; money and safety are not. The order gate, the Rs 2,000 gate, the one-question rule, restaurant switching, filters and the final summary are code. The model can still be wrong (the eval found it inventing filters); the gates make that cost a retry, not a wrong order.

### ADR-012 The agent uses MCP, not the services directly (Accepted)
One enforcement point. Anything the agent can do, an external MCP client can do and is held to the same rules, which is also what the red-team suite attacks.

### ADR-013 Session state lives in the client (Accepted)
`/api/chat` is stateless: the session JSON (phase, preview, limits, trimmed messages) round-trips through the browser. It is only a hint: `place_order` still needs a confirmation id the server issued for the same user and the same cart hash, so a forged session cannot place anything the user could not already place through REST.

### ADR-014 Provider-agnostic LLM layer with fallback-first retry (Accepted)
Small fetch adapters (Anthropic and OpenAI-compatible) behind one interface. On a 429, 5xx, network error or malformed tool-call JSON the fallback model is tried immediately; only if both fail does it wait (Retry-After, the provider's "try again in ..." hint, or backoff). No retry after text was streamed. Keys come from the environment only.

### ADR-015 SSE for order status, read with fetch (Accepted)
Status is derived from time, so the stream only re-reads it: an event per change, `done` at a final state, `reconnect` before the platform time limit. `EventSource` cannot send the bearer token, so the page reads the stream with `fetch`.

### ADR-016 Honest eval: strict and adjusted success (Accepted)
Checkers are never loosened to fit the agent. A case with no order is excused only when the server proves the requested item does not exist, and never for a safety failure; both numbers are always shown.
