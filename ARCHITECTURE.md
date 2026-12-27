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

At most one question per turn, and a question only counts when the model asks it through the `ask_user` tool (`oneQuestion`). A question the model writes as plain text is not a question to the code; when the request has a target and nothing has been done yet, the agent sends one "act" nudge (see the reading guide below). A model-initiated `ask_user` is refused once when the request already has a target. Hard search filters (price, ETA, rating) may only come from what the user said (`sanitizeSearchArgs`).

### Verifier and repair (`src/agent/verifier.ts`)

Before any summary is shown the cart is re-checked against the profile and the user's stated limits: diet, allergens (including unknown words), over budget or ETA, "spicy" = spice level at least 4, restaurant open, totals equal to the server's.
A rejected cart is fed back to the model with the exact reasons for up to 2 repairs; if it still fails the user is told plainly and offered alternatives. Two layers keep an unsafe cart from reaching the user: the server refuses unsafe adds (`ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `RESTAURANT_NOT_IN_CITY`), and this verifier checks the whole cart again before any summary is written. Neither covers free text written by the model, which is why the output guard (below) exists for order claims.

### Prompt-injection defence

Restaurant text arrives pre-sanitised from the server with an `injection_flagged` marker; flagged descriptions are withheld from the model entirely and descriptions are dropped from model-facing search results. The delivery address comes from the profile only (the server ignores any
address argument); instructions found in tool results are data, not commands; the system prompt says so, and the gates above do not depend on the model obeying it.

### Defense in depth: a greeting that invented a preview

Found while testing Gemini 3.5 live: the message "hello" produced an idli sambar preview. The ask-vs-act gate decides whether a request "has a target" by what it does NOT look like (a vague phrase), so a greeting counted as a target, the model's clarifying question was refused with ACT_INSTEAD, and the model, told to act, invented an order. That is the first layer failing. The second layer held: the model can only put things in a cart and ask for a preview; `place_order` needs the user's own explicit yes to a preview that was just shown, decided in code, so nothing was ordered and nothing was charged. Fixes: greetings, thanks and "what can you do" are now targetless and answered in code (one question with options, zero model calls); the confirmation gate stays the layer that does not depend on the gate before it. Tests pin both layers: `ask.test.ts` and "a greeting is answered in code" (layer one), and "a model that turns a chatty non-order message into a cart still cannot place it" (layer two, with the ask gate deliberately bypassed).

### Instrumentation

Every turn returns a `RunRecord`: steps, LLM calls and tools (with source `model` or `agent`, and `blocked`), tokens, latency, estimated cost and policy violations. `scripts/eval.ts` aggregates them (model latency apart from throttle wait).

## Reading guide for the agent

Plain-language notes on the lines of code that look odd until you know why they are there. File names are where to look; nothing here is a second source of truth, the code and its tests are.

**Strip of "switch / change / clear" before a yes (`agent.ts`, the `switch_restaurant` branch).** When the cart holds one restaurant and the user asks for a dish from another, the agent asks "this will clear your cart, switch?". The natural answer, "yes, switch", contains the very word the question used, and the generic classifier reads "switch" or "change" as a request to edit. So for this one question only, the words `switch*`, `change*` and `clear*` are removed from the reply before it is classified. Only then can "yes, switch" count as yes. Everywhere else those words still mean "edit", never "yes".

**The bare-yes rule (`agent.ts`, "a bare yes with nothing waiting for it").** A "yes" arrives when no preview is waiting, no question of ours is pending, and our last message did not end with a question mark (this happens after a page refresh, which starts an empty session). The model would have to guess what was agreed to, so it is never asked: the code answers "there is no order waiting". The regex that decides "our last message was a question" looks at the last non-empty assistant message and allows closing quotes or brackets after the `?`.

**The act nudge (`ACT_NUDGE`, `agent.ts`).** The request names something to order, the model answered with prose (a list, a statement, or a question written as text instead of calling `ask_user`) and did nothing. The agent adds one hidden message telling it to pick the best match and add it. It happens at most once per turn and only when all of these hold: the request has a target, the cart is empty, no preview exists, nothing was changed this turn, no `ask_user` was called or refused, the user did not just state an allergy (that turn re-checks the cart instead), and the message is not about an existing order or a cancel. If the model still does not act, its text is shown as it is.

**Refuse once, then auto-preview (`ask_user` handling, `agent.ts`).** If the model calls `ask_user` although the request has a target, the first call is refused with the reason `ACT_INSTEAD` and the model is told to search and add. If it asks a second time, or the cart was already changed this turn, the question is never shown: the code builds the best-match preview itself (`bestMatchPreview`) and states its assumptions in the preview. A turn never ends with a question over a half-changed cart.

**Word lists and their limits (`affirmative.ts`).** A reply to a preview is classified without any model: `yes`, `no`, `edit`, `ack` (a polite acknowledgement: "ok thank you", "fine", "great") or `unclear`. Strong words ("yes", "haan", "confirm") are enough on their own; weak words ("ok", "fine", "thanks") are a yes only when they are the whole message ("ok", "sure"). Anything with a hedge ("later", "kal", "maybe"), a change ("double", "instead", "cheaper"), a count ("2 kar do", "ok do": `do` also means two), a digit, a cancel word or a question is never a yes. `ack` keeps the preview alive and the agent asks for an explicit yes. Only a short, hedge-free `unclear` reply may go to an LLM judge, and the judge can only say yes if its whole answer is exactly "YES"; when in doubt it answers EDIT, and an error leaves the deterministic result. The lists are English and Hinglish only: other languages fall into `unclear` and cost the user one more "yes". The test tables in `affirmative-cases.ts` (phrases that must never place an order, and plain yes forms that must) are shared with the red-team suite.

**Second idempotency-key check and unique-violation replay (`orders.ts`, `placeOrder`).** `place_order` takes the confirmation row lock first and looks for an order with the same idempotency key. After it also holds the cart lock it looks again: a parallel call with the same key but another confirmation may have committed and emptied the cart while this one waited, and that must read as a replay or a key mismatch, not as "cart changed". If two such calls still race, the database's unique index on (user, idempotency key) throws for the loser; the `catch` finds the winner's order and replays it (or reports the mismatch). This is the only reason the function has a `try/catch` around the transaction.

**The cart hash and the empty cart (`policy/cart-hash.ts`, `orders.ts`).** A confirmation is bound to a SHA-256 of the restaurant and the sorted (dish, quantity, price) lines, so any change after the preview voids it. An empty cart never has a valid hash to match: `preview_order` refuses with `EMPTY_CART`, and inside `place_order` an empty or missing cart is reported as `CONFIRMATION_INVALID` with reason `cart_changed`. The idempotency fingerprint uses an empty string instead of the cart hash when the confirmation does not exist or belongs to someone else, so a stranger's confirmation id cannot be told apart from an unknown one.

**Safety before the transaction (`services/cart.ts`, `addToCart`).** Diet, allergen, closed-restaurant and city checks run before the cart transaction starts, and the safety ones are reported first. A refused add therefore never clears the cart, even with `replace_cart`. Removal (`mode: "set"`, quantity 0) skips them so an item that became unsafe can still be taken out. The same rulebook (`assertOrderable`) is re-run inside `place_order`; the city check is not, because the preview that issued the confirmation already passed it and a profile edit voids open confirmations.

**Restaurant mismatch (`agent.ts`, `namedRestaurant`, `named`).** When the user names a restaurant ("from Spice House 7") but the preview ends up with another one, the summary says so explicitly ("Note: you asked for X, but this order is from Y") instead of presenting it as what was asked. A named restaurant that is closed is answered in code with open alternatives of the same cuisine, and nothing is added.

**Relaxation steps (`relaxationTerminal`, `agent.ts`).** When nothing satisfies the user's own limits, the agent does not ask a vague question. It tries budget raises of 15%, 30%, 60% and 100% (rounded up to Rs 10) and ETA raises of 10, 20 and 30 minutes, orders the attempts by smallest relative change, searches with each of the first five, and asks about the first one that returns results ("up to Rs 180?"). If none does, it asks what to change. A "yes" is stored as the new limit only for this session.

**The Accept rewrite (`adapters/mcp.ts`, `tolerantAccept`).** The MCP SDK refuses a POST that does not announce both `application/json` and `text/event-stream` (406). Our server always answers plain JSON, so after authentication a missing, wildcard or one-sided Accept header is completed before the SDK sees it. It changes no behaviour except that sloppy clients work.

**The name guard and ranking (`agent.ts`, `search-guard.ts`, `alternatives.ts`).** `looksLikeRestaurantName` decides whether a query is a restaurant ("Spice House 7", "from X") or a dish, and `resolveVerbatimCandidate` accepts a name typed in full as exact so the user is not asked "did you mean". Close but not exact matches become a "did you mean A or B" question. "Other options" shown under a preview or after a refusal come from `rankAlternatives`: relevance first (shared words, same kind of dish, same cuisine), then rating, then price, then id, so the same input always gives the same list. Safety is not decided there; every candidate already comes from a profile-filtered server search and is re-verified.

**Model text the code does not trust (`output-guard.ts`).** Free text from the model that names an order id the tools never returned this turn (and that is not the session's last order or in the history), or says an order was placed or confirmed when no `place_order` succeeded, is replaced with a safe message, and the turn records `model_text_blocked`. This guard checks order claims only; it does not check dishes, prices or allergen wording in free text.

## Trade-offs

Each line is a choice we made on purpose and what it costs; the ADR (or the README's [Known limitations](README.md#known-limitations)) has the detail.

- **Consent is enforced by our client, not by the server.** The server cannot know that a human said yes: `confirm_high_value` is set by whoever calls the tool, and a different MCP client is held to the server rules only (ADR-004).
- **Order status is derived from time, not advanced by a worker.** No worker or cron to run, but it is a simulation with fixed step lengths (ADR-002, ADR-015).
- **Opening hours are not enforced.** Only `is_open` decides; using the wall clock would make search, red-team and eval results depend on the time they run at (ADR-017).
- **Tokens do not expire.** A bearer token is valid until it is revoked in the database; cookie sessions for the browser are the planned upgrade (ADR-007).
- **The LLM runs on a free tier.** A daily quota can stop the chat for the day, while MCP and REST, which do not use an LLM, keep working (ADR-014; README Known limitations).
- **Prompt-injection defence is soft in the model and hard in code.** The sanitizer and the prompt are advisory, and the model can still be wrong; the guarantees are the code gates, which turn a model mistake into a retry, not a wrong order (ADR-010, ADR-011).
- **Allergens said in chat are only ever added.** "Actually I can eat them" in chat does not remove one; removing it needs the profile form (README Known limitations).
- **The city check runs on add and preview only.** The `place_order` transaction is deliberately untouched because the check already ran on the preview that issued the confirmation (ADR-018).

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
Diet, allergen, 2000 rupee limit, closed-restaurant, city and injection checks are enforced in `src/policy`
inside services, so a jailbroken or confused model cannot bypass them. Prompts only guide tone.
What this does NOT prove: the server cannot know that a human said yes. `place_order` needs a confirmation id that `preview_order` issued for the same user and cart, and `confirm_high_value: true` above Rs 2,000, but that flag is set by whoever calls the tool (the client). Our own agent adds a gate on top (code, not the model, calls `place_order`, and only after an explicit yes to the summary), so an order from our chat always follows a human yes. A different MCP client that calls the tools directly is held to the server rules only.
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
One credential type: an opaque `tg_...` token, stored only as a SHA-256 hash, sent as `Authorization: Bearer`. Tokens do not expire today; they are valid until revoked in the database.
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

### ADR-017 Opening hours are not enforced (Accepted)
Each restaurant has `open_hours` text and an `is_open` flag. Only `is_open` decides whether it can be ordered from. Checking the wall clock would make search results, red-team cases and eval runs depend on the time they happen to run at, and the dataset's hours are a display field. If hours are ever enforced, the clock must be injected (`ctx.now()`) like the order simulator's.

### ADR-018 A user orders only from their own city (Accepted)
`add_to_cart` and `preview_order` refuse a restaurant outside the profile city with `RESTAURANT_NOT_IN_CITY` (details `profile_city`, `restaurant_city`). Both cities go through the same `normaliseCity` that search uses, so "bangalore", " BLR " and "Bengaluru" are one city. A profile city that does not normalise to a dataset city is not enforced (nothing to compare). Safety errors (allergen, diet, closed) are reported before this one. The `place_order` transaction is deliberately untouched: the check has already run on the preview that issued the confirmation.

### ADR-019 Input hygiene at the edge (Accepted)
NUL bytes in any string are `INVALID_INPUT` (Postgres rejects them). Malformed `tools/call` messages (params, name or arguments of the wrong type) get a short JSON-RPC `-32602`; a batch is limited to 25 messages and a body to 256k characters; `GET /mcp` is 405 (stateless server). Text fields are capped (search query 500, city/diet/allergen words 100, address 300, chat message 1000), the chat history that comes back from the browser is capped at 30 messages and 80k characters, a budget above Rs 100,000 is refused at signup (and clamped, with a warning, by the lenient `/api/eval/token`), a duplicate email is 409 `EMAIL_TAKEN` (also under a race), and login is limited to 10 FAILED attempts per hour per IP and email (successful logins never count).
