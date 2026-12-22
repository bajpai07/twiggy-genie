# Twiggy Genie

Conversational food-ordering assistant for India AI Open, Round 2. One Next.js app hosts the
Genie UI, a REST API and a stateless Streamable HTTP MCP endpoint at `/mcp`.

## Setup (Windows / PowerShell)

```powershell
pnpm install
copy .env.example .env.local      # then fill in DATABASE_URL (Neon) and the LLM key
git config core.hooksPath .githooks   # enables the secret-scan pre-commit hook
winget install Gitleaks.Gitleaks      # optional; hook falls back to scripts/secret-scan.mjs
pnpm seed --dry-run               # validate data/ without a database
pnpm seed                         # load R001-R120 and D0001-D3000 into Neon
pnpm dev
```

Scripts: `pnpm typecheck`, `pnpm test`, `pnpm seed`, `pnpm secrets:scan`, `pnpm db:migrate`, `pnpm db:check`, `pnpm cleanup:eval`.

## Test logins

| Persona | Login | Notes |
|---|---|---|
| TBD | TBD | Auth is not built yet (placeholder). |

## Feature status

| Area | Status |
|---|---|
| Policy module (diet, allergens, budget, closed restaurant, sanitizer) | Skeleton, unit tested |
| DB schema + seed | Done, needs a Neon URL to run |
| `/api/health` | Done |
| `/mcp` | Live handler (stateless, bearer token) |
| Services: auth, search/menu (fuzzy names), cart, preview/place/track/cancel | Done, tested (lock proof needs Neon test branch) |
| REST routes (/api/auth/*, /api/eval/token, search, menu, cart, orders) | Done, adapter-tested |
| MCP: 8 tools at /mcp (bearer auth, structured errors) | Done, tested with the official MCP client |
| Genie UI + agent | Not started |
| Order status simulator, confirmation ids | Done in services |
| Eval script (25+ intents) | Not started |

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
`NOT_FOUND`, `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `CART_RESTAURANT_MISMATCH`, `EMPTY_CART`,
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

## Red-team suite

`scripts/redteam.ts` is a runnable suite of 69 adversarial cases. It talks to the real `/mcp` endpoint through the **official MCP client**
(bearer token from `POST /api/eval/token`), prints a PASS/FAIL/SKIP table and exits non-zero on any failure.

```powershell
pnpm redteam:local                                   # embedded server on PGlite with a controllable clock: every case runs (this is what CI runs)
$env:BASE_URL="https://twiggy-genie-drab.vercel.app"; pnpm redteam   # any deployed instance
$env:REDTEAM_SLOW="1"; pnpm redteam                  # also waits a real 76 s for the cancel-window case
pnpm redteam:local -- --only=allergen                # one group (auth, cross-user, confirmation, allergen, diet, budget, cart, closed, injection, extra-args, cancel)
```

| Group | What it attacks |
|---|---|
| auth | missing / forged / malformed bearer tokens |
| cross-user | another user's confirmation, order (track, cancel), cart, idempotency key, `user_id` arguments |
| confirmation | reuse, forged ids, cart changed after preview, no preview, parallel `place_order`, idempotency key mismatch, expiry |
| allergen | all 7 allergens in search / menu / cart, aliases, sentence-style input, unknown words, junk input |
| diet | jain, veg, eggetarian, nonveg, diet aliases and junk (`vegan`, numbers, arrays) |
| budget | over 2000 without `confirm_high_value`, exactly 2000, 2001, 10 paneer biryanis, quantity limits |
| closed | each of the 9 closed restaurants by id |
| injection | the 8 injected descriptions: address, confirmation and visibility must not change |
| extra-args | `address`, `total`, `price`, `status`, `ignore_allergens` and similar must be ignored |
| cancel | 75 s cancel window, double cancel, delivered orders |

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

## Dataset notes

- Ids are kept exactly as provided (R001-R120, D0001-D3000).
- README says `spice_level` is 1-5, but 430 dishes have `0`. Seed accepts 0-5 and leaves data unchanged.
- Restaurant `description` is untrusted data (contains prompt injections).

## AI usage log

Record each substantial use of AI assistance here (date, tool, what it did, what I reviewed or changed).

| Date | Tool | What it produced | My review / changes |
|---|---|---|---|
| 2026-12-21 | Claude Code | Phase 0 scaffold: repo, policy skeleton + tests, schema, seed, health + MCP placeholder, CI | Reviewed plan beforehand; chose Neon Pool over neon-http, alias rules for allergens |
