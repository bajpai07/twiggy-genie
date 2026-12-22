# Architecture

```
Genie UI (Next.js) ─┐
REST /api/*  ───────┼─> src/services (business logic) ─> src/db (Drizzle + Neon Pool)
MCP /mcp tools ─────┘            │
                                 └─> src/policy (pure rules: diet, allergens, budget, closed, sanitizer)
```

Rule: REST routes and MCP tools are thin adapters (parse input with zod, call a service, shape output).
Business rules live in `src/policy` and `src/services`, never in prompts or route handlers.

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
