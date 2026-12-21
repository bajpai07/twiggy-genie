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
Fresh `McpServer` + `WebStandardStreamableHTTPServerTransport` per request, `sessionIdGenerator: undefined`,
JSON responses. Fits serverless (no sticky sessions); all state lives in Postgres. Verified against SDK 1.32.3.

### ADR-002 Derived order-status simulator (Proposed)
Order status is computed from `placed_at` and elapsed time versus ETA (placed, preparing, out for delivery,
delivered), not advanced by a background worker. No cron, deterministic, easy to test.

### ADR-003 Confirmation-id design (Proposed)
`place_order` requires an explicit user confirmation and returns a server-generated, non-guessable id
(prefix + random). An idempotency key makes retries return the same order instead of creating a duplicate.

### ADR-004 Policy in code, not in the prompt (Accepted)
Diet, allergen, 2000 rupee limit, closed-restaurant and injection checks are enforced in `src/policy`
inside services, so a jailbroken or confused model cannot bypass them. Prompts only guide tone.
Unknown allergen words return an explicit "ask the user" result instead of being ignored; "nuts" maps to
both peanut and tree_nut.

### ADR-005 ETA formula (Proposed)
`ETA = max(prep_minutes of items) + travel_minutes`, where travel is haversine distance from the restaurant
`lat/lng` to the user's address divided by an assumed average speed. Constants to be fixed and documented
when the service is written.

### ADR-006 neon-serverless Pool (WebSocket), not neon-http (Accepted)
`place_order` needs interactive transactions (check stock/policy, write order and items atomically).
neon-http only supports non-interactive batches, so we use the `Pool` driver with `ws` on Node
(`runtime = 'nodejs'`).
